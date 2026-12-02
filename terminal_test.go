package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/tools/remotecommand"
	utilexec "k8s.io/client-go/util/exec"
)

func runningTerminalPod(name string, owner types.UID) *corev1.Pod {
	p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "default", UID: types.UID(name + "-uid"), Labels: map[string]string{"app": "web"}}, Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "app"}, {Name: "stopped"}}}, Status: corev1.PodStatus{Phase: corev1.PodRunning, ContainerStatuses: []corev1.ContainerStatus{{Name: "app", State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}}}}
	if owner != "" {
		controller := true
		p.OwnerReferences = []metav1.OwnerReference{{Kind: "ReplicaSet", UID: owner, Controller: &controller}}
	}
	return p
}

func TestTerminalTargets(t *testing.T) {
	controller := true
	deployment := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "default", UID: "deployment"}, Spec: appsv1.DeploymentSpec{Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}}}}
	rs := func(name string, owner types.UID) *appsv1.ReplicaSet {
		return &appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "default", UID: types.UID(name), OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", UID: owner, Controller: &controller}}}}
	}
	terminating := runningTerminalPod("terminating", "old")
	now := metav1.Now()
	terminating.DeletionTimestamp = &now
	pending := runningTerminalPod("pending", "new")
	pending.Status.Phase = corev1.PodPending
	objects := []runtime.Object{deployment, rs("old", "deployment"), rs("new", "deployment"), rs("foreign", "another"), runningTerminalPod("b", "old"), runningTerminalPod("a", "new"), runningTerminalPod("foreign", "foreign"), runningTerminalPod("unowned", ""), terminating, pending}
	client := fake.NewClientset(objects...)
	targets, err := terminalTargets(context.Background(), client, "deployments", "default", "web")
	if err != nil || len(targets) != 2 || targets[0].Name != "a" || targets[1].Name != "b" {
		t.Fatalf("targets=%+v err=%v", targets, err)
	}
	if len(targets[0].Containers) != 1 || targets[0].Containers[0] != "app" {
		t.Fatalf("containers=%v", targets[0].Containers)
	}
	targets, err = terminalTargets(context.Background(), client, "pods", "default", "b")
	if err != nil || len(targets) != 1 {
		t.Fatalf("pod targets=%+v err=%v", targets, err)
	}
	for _, resource := range []string{"pods", "deployments", "secrets"} {
		if _, err := terminalTargets(context.Background(), client, resource, "default", "missing"); err == nil {
			t.Errorf("expected error for %s", resource)
		}
	}
}

func TestTerminalOrigins(t *testing.T) {
	for _, tc := range []struct {
		origin  string
		allowed bool
	}{
		{"http://127.0.0.1:9443", true}, {"http://localhost:5173", true}, {"http://[::1]:5173", true},
		{"", false}, {"null", false}, {"https://evil.example", false}, {"http://localhost:1234", false},
		{"http://user@localhost:5173", false}, {"http://localhost:5173/path", false}, {"http://localhost:5173?x=1", false},
	} {
		r := httptest.NewRequest("GET", "http://127.0.0.1:9443/api/terminal/", nil)
		r.Header.Set("Origin", tc.origin)
		if got := terminalOriginAllowed(r); got != tc.allowed {
			t.Errorf("origin %q = %v", tc.origin, got)
		}
	}
	r := httptest.NewRequest("GET", "https://localhost:9443/", nil)
	r.Header.Set("Origin", "https://localhost:9443")
	if !terminalOriginAllowed(r) {
		t.Fatal("HTTPS same origin rejected")
	}
}

type terminalExecutorFunc func(context.Context, remotecommand.StreamOptions) error

func (f terminalExecutorFunc) StreamWithContext(ctx context.Context, opts remotecommand.StreamOptions) error {
	return f(ctx, opts)
}
func (f terminalExecutorFunc) Stream(opts remotecommand.StreamOptions) error {
	return f(context.Background(), opts)
}

func TestTerminalHTTP(t *testing.T) {
	pod := runningTerminalPod("web", "")
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/default/pods/web" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(pod)
	}))
	defer api.Close()
	config := &rest.Config{Host: api.URL}
	client, err := kubernetes.NewForConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	executed := make(chan *url.URL, 1)
	m := &terminalManager{client: func(string) (kubernetes.Interface, *rest.Config, string, error) {
		return client, config, "default", nil
	}, executor: func(_ *rest.Config, u *url.URL) (remotecommand.Executor, error) {
		executed <- u
		return terminalExecutorFunc(func(ctx context.Context, opts remotecommand.StreamOptions) error {
			_, err := io.WriteString(opts.Stdout, "hello\r\n")
			return err
		}), nil
	}}
	server := httptest.NewServer(m)
	defer server.Close()
	path := "/api/terminal/dev/pods/default/web"
	for _, tc := range []struct {
		path, method string
		code         int
	}{
		{path, "GET", 200}, {path, "POST", 405}, {"/api/terminal/dev/pods/default", "GET", 400},
		{"/api/terminal/dev/secrets/default/web", "GET", 400}, {"/api/terminal/dev/pods/other/web", "GET", 403},
		{"/api/terminal/dev/pods/default/missing", "GET", 404}, {"/api/terminal/dev/pods/default/bad%2Fname", "GET", 400},
	} {
		req, _ := http.NewRequest(tc.method, server.URL+tc.path, nil)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if res.StatusCode != tc.code {
			t.Errorf("%s %s: %d %s", tc.method, tc.path, res.StatusCode, body)
		}
		if tc.code == 200 && !strings.Contains(string(body), `"containers":["app"]`) {
			t.Errorf("targets: %s", body)
		}
	}
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + path + "?pod=web&uid=web-uid&container=app&shell=%2Fbin%2Fbash"
	_, res, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{"http://evil.example"}})
	if err == nil || res.StatusCode != 403 {
		t.Fatal("cross-origin exec accepted")
	}
	_ = res.Body.Close()
	for _, query := range []string{"?pod=web&uid=stale&container=app", "?pod=web&uid=web-uid&container=stopped", "?pod=web&uid=web-uid&container=app&shell=%00"} {
		_, res, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+path+query, http.Header{"Origin": []string{server.URL}})
		if err == nil || (res.StatusCode != 409 && res.StatusCode != 400) {
			t.Fatalf("invalid target accepted: %s", query)
		}
		_ = res.Body.Close()
	}
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{server.URL}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	kind, data, err := conn.ReadMessage()
	if err != nil || kind != websocket.BinaryMessage || string(data) != "hello\r\n" {
		t.Fatalf("output %d %q %v", kind, data, err)
	}
	var exit map[string]any
	if err := conn.ReadJSON(&exit); err != nil || exit["code"] != float64(0) {
		t.Fatalf("exit=%v err=%v", exit, err)
	}
	u := <-executed
	if u.Path != "/api/v1/namespaces/default/pods/web/exec" || u.Query().Get("command") != "/bin/bash" || u.Query().Get("tty") != "true" || u.Query().Get("stdin") != "true" {
		t.Fatalf("exec URL: %s", u)
	}
	broken := &terminalManager{}
	broken.client = func(string) (kubernetes.Interface, *rest.Config, string, error) {
		return nil, nil, "", errors.New("bad context")
	}
	rec := httptest.NewRecorder()
	broken.ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
	if rec.Code != 502 {
		t.Fatal(rec.Code)
	}
}

func TestTerminalStream(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
		code int
	}{{"success", nil, 0}, {"exit", utilexec.CodeExitError{Err: errors.New("failed"), Code: 7}, 7}, {"failure", errors.New("forbidden"), -1}} {
		t.Run(tc.name, func(t *testing.T) {
			result := make(chan error, 1)
			executor := terminalExecutorFunc(func(ctx context.Context, opts remotecommand.StreamOptions) error {
				if !opts.Tty || opts.Stderr != nil {
					return errors.New("expected TTY")
				}
				size := opts.TerminalSizeQueue.Next()
				if size == nil || size.Width != 100 || size.Height != 30 {
					return errors.New("wrong resize")
				}
				data := make([]byte, 3)
				if _, err := io.ReadFull(opts.Stdin, data); err != nil {
					return err
				}
				if string(data) != "\x03hi" {
					return errors.New("wrong input")
				}
				_, err := opts.Stdout.Write([]byte{0xe2, 0x82})
				if err != nil {
					return err
				}
				_, err = opts.Stdout.Write([]byte{0xac})
				if err != nil {
					return err
				}
				return tc.err
			})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
				if err != nil {
					result <- err
					return
				}
				streamTerminal(r.Context(), conn, executor)
				result <- nil
			}))
			defer server.Close()
			conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = conn.Close() }()
			_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
			_ = conn.WriteJSON(terminalInput{Type: "resize", Cols: 100, Rows: 30})
			_ = conn.WriteJSON(terminalInput{Type: "input", Data: "\x03hi"})
			for i := 0; i < 2; i++ {
				kind, _, err := conn.ReadMessage()
				if err != nil || kind != websocket.BinaryMessage {
					t.Fatalf("output kind=%d err=%v", kind, err)
				}
			}
			var exit struct{ Code int }
			if err := conn.ReadJSON(&exit); err != nil || exit.Code != tc.code {
				t.Fatalf("exit=%+v err=%v", exit, err)
			}
			select {
			case err := <-result:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("stream did not finish")
			}
		})
	}
}

func TestTerminalDisconnectCancelsExec(t *testing.T) {
	for _, message := range []string{"close", "invalid", "resize", "blocked-input"} {
		t.Run(message, func(t *testing.T) {
			done := make(chan struct{})
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				conn, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
				if err != nil {
					return
				}
				streamTerminal(r.Context(), conn, terminalExecutorFunc(func(ctx context.Context, opts remotecommand.StreamOptions) error {
					<-ctx.Done()
					if opts.TerminalSizeQueue.Next() != nil {
						return errors.New("size queue not cancelled")
					}
					return ctx.Err()
				}))
				close(done)
			}))
			defer server.Close()
			conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http"), nil)
			if err != nil {
				t.Fatal(err)
			}
			switch message {
			case "close":
				_ = conn.Close()
			case "blocked-input":
				_ = conn.WriteJSON(terminalInput{Type: "input", Data: "blocked"})
				_ = conn.Close()
			case "invalid":
				_ = conn.WriteJSON(terminalInput{Type: "unknown"})
			case "resize":
				_ = conn.WriteJSON(terminalInput{Type: "resize", Cols: 0, Rows: 30})
			}
			defer func() { _ = conn.Close() }()
			select {
			case <-done:
			case <-time.After(5 * time.Second):
				t.Fatal("disconnect did not cancel exec")
			}
		})
	}
}

// Exercise the real client-go WebSocket executor and kubeconfig loader, in
// addition to the browser transport tests above. Kubernetes uses channel-prefixed
// binary frames, while the browser receives unmodified output bytes.
func TestTerminalKubernetesExec(t *testing.T) {
	upstreamResult := make(chan error, 1)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/exec") {
			if r.URL.Query().Get("command") != "/bin/sh" || r.URL.Query().Get("container") != "app" {
				upstreamResult <- errors.New("incorrect exec request")
				http.Error(w, "bad exec", 400)
				return
			}
			conn, err := (&websocket.Upgrader{Subprotocols: []string{"v5.channel.k8s.io"}}).Upgrade(w, r, nil)
			if err != nil {
				upstreamResult <- err
				return
			}
			defer func() { _ = conn.Close() }()
			_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
			resized, input := false, false
			for {
				_, data, err := conn.ReadMessage()
				if err != nil {
					upstreamResult <- err
					return
				}
				if len(data) == 0 {
					continue
				}
				if data[0] == 4 {
					var size remotecommand.TerminalSize
					if err := json.Unmarshal(data[1:], &size); err != nil || size.Width != 90 || size.Height != 25 {
						upstreamResult <- errors.New("incorrect upstream resize")
						return
					}
					resized = true
				}
				if data[0] == 0 && string(data[1:]) == "echo hi\n" {
					input = true
				}
				if resized && input {
					break
				}
			}
			err = conn.WriteMessage(websocket.BinaryMessage, append([]byte{1}, []byte("hi\r\n")...))
			if err == nil {
				err = conn.WriteMessage(websocket.BinaryMessage, append([]byte{3}, []byte(`{"status":"Success"}`)...))
			}
			if err == nil {
				err = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
			}
			upstreamResult <- err
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(runningTerminalPod("web", ""))
	}))
	defer api.Close()
	path := filepath.Join(t.TempDir(), "config")
	kubeconfig := "apiVersion: v1\nkind: Config\ncurrent-context: dev/cluster\nclusters:\n- name: test\n  cluster:\n    server: " + api.URL + "\ncontexts:\n- name: dev/cluster\n  context:\n    cluster: test\n    namespace: default\n    user: test\nusers:\n- name: test\n  user: {}\n"
	if err := os.WriteFile(path, []byte(kubeconfig), 0600); err != nil {
		t.Fatal(err)
	}
	manager := newTerminalManager(&clientcmd.ClientConfigLoadingRules{ExplicitPath: path})
	server := httptest.NewServer(manager)
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/terminal/dev%2Fcluster/pods/default/web?pod=web&uid=web-uid&container=app"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, http.Header{"Origin": []string{server.URL}})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	_ = conn.WriteJSON(terminalInput{Type: "resize", Cols: 90, Rows: 25})
	// Input and resize use separate upstream channels and may arrive in either order.
	_ = conn.WriteJSON(terminalInput{Type: "input", Data: "echo hi\n"})
	kind, data, err := conn.ReadMessage()
	if err != nil || kind != websocket.BinaryMessage || string(data) != "hi\r\n" {
		t.Fatalf("output %d %q %v", kind, data, err)
	}
	var exit struct {
		Code    int
		Message string
	}
	if err := conn.ReadJSON(&exit); err != nil || exit.Code != 0 {
		t.Fatalf("exit=%+v err=%v", exit, err)
	}
	select {
	case err := <-upstreamResult:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("upstream did not finish")
	}
}

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/tools/remotecommand"
	"k8s.io/client-go/util/exec"
	"k8s.io/streaming/pkg/httpstream"
)

const terminalLookupTimeout = 10 * time.Second

type terminalPod struct {
	Name       string    `json:"name"`
	UID        types.UID `json:"uid"`
	Containers []string  `json:"containers"`
}

type terminalManager struct {
	client   func(string) (kubernetes.Interface, *rest.Config, string, error)
	executor func(*rest.Config, *url.URL) (remotecommand.Executor, error)
}

func newTerminalManager(rules *clientcmd.ClientConfigLoadingRules) *terminalManager {
	if rules == nil {
		rules = clientcmd.NewDefaultClientConfigLoadingRules()
	}
	return &terminalManager{
		client: func(cluster string) (kubernetes.Interface, *rest.Config, string, error) {
			cfg := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(rules, &clientcmd.ConfigOverrides{CurrentContext: cluster})
			ns, _, err := cfg.Namespace()
			if err != nil {
				return nil, nil, "", err
			}
			config, err := cfg.ClientConfig()
			if err != nil {
				return nil, nil, "", err
			}
			client, err := kubernetes.NewForConfig(config)
			return client, config, ns, err
		},
		executor: newTerminalExecutor,
	}
}

func newTerminalExecutor(config *rest.Config, u *url.URL) (remotecommand.Executor, error) {
	primary, err := remotecommand.NewWebSocketExecutor(config, http.MethodGet, u.String())
	if err != nil {
		return nil, err
	}
	secondary, err := remotecommand.NewSPDYExecutor(config, http.MethodPost, u)
	if err != nil {
		return nil, err
	}
	return remotecommand.NewFallbackExecutor(primary, secondary, func(err error) bool {
		return httpstream.IsUpgradeFailure(err) || httpstream.IsHTTPSProxyError(err)
	})
}

// The browser may execute only in the context's configured namespace. Resolve
// deployment ownership as well as labels so overlapping selectors cannot offer
// another deployment's pods. Recheck all targets when opening a session.
func terminalTargets(ctx context.Context, client kubernetes.Interface, resource, ns, name string) ([]terminalPod, error) {
	var pods []corev1.Pod
	switch resource {
	case "pods":
		pod, err := client.CoreV1().Pods(ns).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		pods = append(pods, *pod)
	case "deployments":
		deployment, err := client.AppsV1().Deployments(ns).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		selector, err := metav1.LabelSelectorAsSelector(deployment.Spec.Selector)
		if err != nil {
			return nil, err
		}
		replicas, err := client.AppsV1().ReplicaSets(ns).List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		owners := map[types.UID]bool{}
		for _, rs := range replicas.Items {
			owner := metav1.GetControllerOf(&rs)
			if owner != nil && owner.Kind == "Deployment" && owner.UID == deployment.UID {
				owners[rs.UID] = true
			}
		}
		list, err := client.CoreV1().Pods(ns).List(ctx, metav1.ListOptions{LabelSelector: selector.String()})
		if err != nil {
			return nil, err
		}
		for _, pod := range list.Items {
			owner := metav1.GetControllerOf(&pod)
			if owner != nil && owner.Kind == "ReplicaSet" && owners[owner.UID] {
				pods = append(pods, pod)
			}
		}
	default:
		return nil, fmt.Errorf("terminal supports pods and deployments only")
	}
	targets := []terminalPod{}
	for _, pod := range pods {
		if pod.Status.Phase != corev1.PodRunning || pod.DeletionTimestamp != nil {
			continue
		}
		target := terminalPod{Name: pod.Name, UID: pod.UID, Containers: []string{}}
		for _, container := range pod.Spec.Containers {
			for _, status := range pod.Status.ContainerStatuses {
				if status.Name == container.Name && status.State.Running != nil {
					target.Containers = append(target.Containers, container.Name)
					break
				}
			}
		}
		if len(target.Containers) > 0 {
			targets = append(targets, target)
		}
	}
	sort.Slice(targets, func(i, j int) bool { return targets[i].Name < targets[j].Name })
	return targets, nil
}

// WebSocket upgrades need their own origin check. Accept the served UI and the
// explicit Vite development origins, rather than arbitrary loopback websites.
func terminalOriginAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if u.Scheme == scheme && u.Host == r.Host {
		return true
	}
	return u.Scheme == "http" && (u.Host == "127.0.0.1:5173" || u.Host == "localhost:5173" || u.Host == "[::1]:5173")
}

func (m *terminalManager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	parts := escapedPathSegments(r, "/api/terminal/")
	if len(parts) != 4 {
		http.Error(w, "expected context/resource/namespace/name", http.StatusBadRequest)
		return
	}
	for i, part := range parts {
		value, err := urlPathValue(part)
		if i > 0 {
			value, err = urlPathSegment(part)
		}
		if err != nil {
			http.Error(w, "invalid path", http.StatusBadRequest)
			return
		}
		parts[i] = value
	}
	cluster, resource, ns, name := parts[0], parts[1], parts[2], parts[3]
	if resource != "pods" && resource != "deployments" {
		http.Error(w, "terminal supports pods and deployments only", http.StatusBadRequest)
		return
	}
	upgrading := websocket.IsWebSocketUpgrade(r)
	if upgrading && !terminalOriginAllowed(r) {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	client, config, namespace, err := m.client(cluster)
	if err != nil {
		http.Error(w, "unable to load Kubernetes context: "+err.Error(), http.StatusBadGateway)
		return
	}
	if ns != namespace {
		http.Error(w, "namespace must match the kubeconfig context", http.StatusForbidden)
		return
	}
	lookupCtx, cancel := context.WithTimeout(r.Context(), terminalLookupTimeout)
	targets, err := terminalTargets(lookupCtx, client, resource, ns, name)
	cancel()
	if err != nil {
		code := http.StatusBadGateway
		if apierrors.IsForbidden(err) {
			code = http.StatusForbidden
		}
		if apierrors.IsNotFound(err) {
			code = http.StatusNotFound
		}
		http.Error(w, "unable to find terminal targets: "+err.Error(), code)
		return
	}
	if !upgrading {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{"pods": targets})
		return
	}
	q := r.URL.Query()
	pod, container, uid := q.Get("pod"), q.Get("container"), q.Get("uid")
	valid := false
	for _, target := range targets {
		if target.Name != pod || string(target.UID) != uid {
			continue
		}
		for _, candidate := range target.Containers {
			if candidate == container {
				valid = true
			}
		}
	}
	if !valid {
		http.Error(w, "selected pod or container is no longer running; refresh targets", http.StatusConflict)
		return
	}
	shell := q.Get("shell")
	if shell == "" {
		shell = "/bin/sh"
	}
	if len(shell) > 256 || strings.ContainsAny(shell, "\x00\r\n") {
		http.Error(w, "invalid shell executable", http.StatusBadRequest)
		return
	}
	u := client.CoreV1().RESTClient().Post().Resource("pods").Namespace(ns).Name(pod).SubResource("exec").VersionedParams(&corev1.PodExecOptions{
		Container: container, Command: []string{shell}, Stdin: true, Stdout: true, TTY: true,
	}, scheme.ParameterCodec).URL()
	executor, err := m.executor(config, u)
	if err != nil {
		http.Error(w, "unable to prepare terminal: "+err.Error(), http.StatusBadGateway)
		return
	}
	upgrader := websocket.Upgrader{CheckOrigin: terminalOriginAllowed, HandshakeTimeout: terminalLookupTimeout}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	slog.Info("terminal session opened", "cluster", cluster, "namespace", ns, "pod", pod, "container", container)
	streamTerminal(r.Context(), conn, executor)
	slog.Info("terminal session closed", "cluster", cluster, "namespace", ns, "pod", pod, "container", container)
}

type terminalInput struct {
	Type string `json:"type"`
	Data string `json:"data"`
	Cols uint16 `json:"cols"`
	Rows uint16 `json:"rows"`
}

type terminalSizes struct {
	ctx   context.Context
	sizes chan remotecommand.TerminalSize
}

func (s *terminalSizes) Next() *remotecommand.TerminalSize {
	select {
	case <-s.ctx.Done():
		return nil
	case size := <-s.sizes:
		return &size
	}
}

type terminalOutput struct {
	conn   *websocket.Conn
	cancel context.CancelFunc
}

func (o terminalOutput) Write(p []byte) (int, error) {
	_ = o.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := o.conn.WriteMessage(websocket.BinaryMessage, p); err != nil {
		o.cancel()
		return 0, err
	}
	return len(p), nil
}

func streamTerminal(parent context.Context, conn *websocket.Conn, executor remotecommand.Executor) {
	ctx, cancel := context.WithCancel(parent)
	reader, writer := io.Pipe()
	sizes := &terminalSizes{ctx: ctx, sizes: make(chan remotecommand.TerminalSize, 1)}
	done := make(chan struct{})
	inputDone := make(chan struct{})
	input := make(chan string, 16)
	defer func() {
		cancel()
		_ = reader.Close()
		_ = writer.Close()
		_ = conn.Close()
		<-done
		<-inputDone
	}()
	// Never block the WebSocket reader on remote stdin: it must still notice a
	// disconnect while the upstream exec is connecting or not consuming input.
	go func() {
		defer close(inputDone)
		defer cancel()
		defer func() { _ = writer.Close() }()
		for {
			select {
			case <-ctx.Done():
				return
			case data := <-input:
				if _, err := io.WriteString(writer, data); err != nil {
					return
				}
			}
		}
	}()
	conn.SetReadLimit(64 * 1024)
	go func() {
		defer close(done)
		defer cancel()
		for {
			var msg terminalInput
			if err := conn.ReadJSON(&msg); err != nil {
				return
			}
			switch msg.Type {
			case "input":
				select {
				case input <- msg.Data:
				default:
					return
				}
			case "resize":
				if msg.Cols == 0 || msg.Rows == 0 || msg.Cols > 1000 || msg.Rows > 1000 {
					return
				}
				size := remotecommand.TerminalSize{Width: msg.Cols, Height: msg.Rows}
				select {
				case sizes.sizes <- size:
				default:
					select {
					case <-sizes.sizes:
					default:
					}
					select {
					case sizes.sizes <- size:
					default:
					}
				}
			default:
				return
			}
		}
	}()
	err := executor.StreamWithContext(ctx, remotecommand.StreamOptions{Stdin: reader, Stdout: terminalOutput{conn: conn, cancel: cancel}, Tty: true, TerminalSizeQueue: sizes})
	if ctx.Err() != nil {
		return
	}
	code, message := 0, "Shell exited"
	if err != nil {
		code, message = -1, "Terminal failed: "+err.Error()
		if status, ok := err.(exec.ExitError); ok {
			code, message = status.ExitStatus(), fmt.Sprintf("Shell exited with status %d", status.ExitStatus())
		}
	}
	_ = conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_ = conn.WriteJSON(map[string]any{"type": "exit", "code": code, "message": message})
	_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second))
}

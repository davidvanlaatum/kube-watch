![Go Coverage](https://img.shields.io/endpoint?url=https://gist.githubusercontent.com/davidvanlaatum/b4f56efa2428740a17cdf241c5c700c1/raw/coverage.json)
![Frontend Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fdavidvanlaatum%2Fb4f56efa2428740a17cdf241c5c700c1%2Fraw%2Fkube-watch-lcov-coverage.json&label=Frontend%20Coverage)

kube-watch — prototype

Overview
- Go backend: discovers kubeconfig contexts, opens watches to clusters/resources and exposes SSE endpoints over HTTPS (self-signed certs in ./certs).
- Vite + React frontend: proxies /api (including terminal WebSockets), /sse, and /logs during development and is embedded into the Go binary from web/dist for production.
- Pod and Deployment details include a Terminal tab for interactive shells in a selected running container.
- Pod and Deployment details include a Logs tab that tails all containers, defaults to the last 200 lines, and live-follows new log lines.
- Helm releases are exposed as a read-only synthetic resource with release status, chart/app versions, revision, update time, and revision history in the details drawer.
- Released binaries include build-time version metadata and the UI checks GitHub for newer releases.
- Resources with `metadata.deletionTimestamp` are dimmed and crossed out while deletion is in progress. They remain selectable for inspecting YAML and finalizers, and stay visible until actually removed.
- Removed resources stay visible for five seconds as dimmed, crossed-out rows before disappearing. Their details close immediately, and removed rows cannot be selected.
- Resource tables include client-side filters for name, status, labels, and resource-specific quick toggles such as pod restarts and readiness.

Screenshots

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/resource-overview-dark.png">
  <img src="docs/screenshots/resource-overview.png" alt="kube-watch pod resource overview" width="900">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/details-yaml-dark.png">
  <img src="docs/screenshots/details-yaml.png" alt="kube-watch normal-size pod YAML details" width="900">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/maximized-logs-dark.png">
  <img src="docs/screenshots/maximized-logs.png" alt="kube-watch maximized live log viewer" width="900">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/terminal-dark.png">
  <img src="docs/screenshots/terminal.png" alt="kube-watch interactive pod terminal with container selection" width="900">
</picture>

Removed resources briefly remain crossed out:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/removed-resource-dark.png">
  <img src="docs/screenshots/removed-resource.png" alt="Removed pod shown dimmed and crossed out during the five-second grace period" width="900">
</picture>

Resources being deleted remain available for inspection:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/deleting-resource-dark.png">
  <img src="docs/screenshots/deleting-resource.png" alt="Pod being deleted remains crossed out and selectable, with deletion timestamp and finalizers in its YAML details" width="900">
</picture>

Regenerate the screenshots from the deterministic Playwright fixture with:

```sh
# Stop any Vite server already using port 5173.
cd web
npm ci
npx playwright install chromium
npm run screenshots:readme
```

Install
- Prefer the pre-built binaries from GitHub Releases: https://github.com/davidvanlaatum/kube-watch/releases
- Download the archive for your OS/architecture, extract `kube-watch`, and run it from your terminal. After installing on macOS/Linux, use `kube-watch selfupdate` to update in place. On Windows, update by downloading the latest archive and replacing `kube-watch.exe` manually.

Quick start (local)
1. Ensure kubectl and gcloud (if using GKE) are installed and kubeconfig has contexts that can authenticate. GKE contexts that use `gke-gcloud-auth-plugin` require the plugin to be installed and valid `gcloud` credentials. Kubeconfig loading follows client-go/kubectl-style defaults, including `$KUBECONFIG` with multiple files and fallback to `~/.kube/config`.

2. Start Go backend (it listens on 127.0.0.1:9443 and will generate self-signed certs in ./certs):
   go mod tidy
   go run .

3. In another shell, start the Vite dev server:
   cd web
   npm install
   npm run dev

4. Open http://localhost:5173. Vite will proxy API and SSE to the Go backend at https://127.0.0.1:9443.

Production build:
   cd web
   npm run build
   cd ..
   go build -o kube-watch .

Tests:
   go test -race ./...
   cd web
   npm ci
   npm run typecheck
   npm run test:unit:coverage
   npx playwright install chromium
   npm run test:e2e

CI:
- GitHub Actions runs on pushes to `main` and pull requests.
- Go tests cover HTTP routing/SSE, namespace-scoped manager setup, deployment log watch/reconnect behavior, and Helm refresh/history using fake clients and local HTTP fixtures; no live cluster is required.
- CI runs Go tests with the race detector, web type-checking, Vitest unit tests, Playwright Chromium tests, the Vite production build, and the final Go binary build with embedded web assets.
- CI measures Go statement coverage, posts coverage details to pull requests, and updates the current Go coverage badge from `main`. The Go statement coverage minimum is 80%; frontend coverage is tracked separately.
- Fork and Dependabot pull requests run the same race-enabled Go tests and 80% coverage gate without publishing Git notes or PR coverage comments. Frontend coverage comments require a generated report and a same-repository PR with a writable token.
- CI posts a frontend Vitest coverage summary to pull requests and updates the frontend coverage badge from `main` using the same coverage Gist.
- The coverage badge workflow requires the `COVERAGE_GIST_SECRET` GitHub Actions secret with permission to update the dedicated [coverage Gist](https://gist.github.com/davidvanlaatum/b4f56efa2428740a17cdf241c5c700c1).

Review process:
- For direct agent-assisted changes, run the same review lenses before committing even when no PR is created.
- Use the pull request template for every non-trivial PR.
- Required review lenses: Senior Go/TypeScript for concurrency/watch/channel correctness plus React hook dependencies, EventSource lifecycle, browser routing, and UI state consistency; Senior QA for regression and browser/SSE behavior; Kubernetes/ops for RBAC/kubeconfig/resourceVersion behavior; Security for credentials/self-update/TLS concerns; and Release/docs for GoReleaser/version/install documentation.
- Actionable in-scope review findings should be fixed before commit, followed by relevant validation and another review pass. Repeat review/fix/validate until no actionable in-scope feedback remains. Any review feedback that is not actioned must be called out with the reason.
- Small documentation-only changes may use a lighter review, but runtime, release, auth, watch, log, or self-update changes should cover all lenses.

Release build:
- Pushing a tag that matches `vX.X.X` runs GitHub Actions validation and then GoReleaser.
- GoReleaser runs `npm ci --prefix web` and `npm run build --prefix web` before compiling so released binaries embed the production UI from `web/dist`.
- GoReleaser injects version, commit, and build date into the binary. The UI checks `/api/version` hourly and when the tab becomes visible. It links to a newer GitHub release when available and reloads the current view when it detects a different running release build. Automatic reloads are disabled under the Vite development server and during transitions involving a backend that reports `dev`.
- Release artifacts are built for Linux, macOS, and Windows on amd64 and arm64, with checksums uploaded to the GitHub Release.
- To update an installed binary in place on macOS/Linux, run `kube-watch selfupdate`. It downloads the latest compatible GitHub Release asset, verifies it against `checksums.txt`, and replaces the current executable. This is an integrity check only: the checksum file is downloaded from the same release and is not independently authenticated by a signature. Verify release provenance or signatures separately when stronger supply-chain assurance is required. Use `kube-watch selfupdate --force` to reinstall the latest release even when the current version is not older. On Windows, download the latest archive and replace `kube-watch.exe` manually.

Maintainer release flow:
- Choose the candidate tag using the [release number policy](PLAN.md#release-number-policy), based on the externally observable behavior rather than the size of the diff alone or dependency versions: patch releases contain backward-compatible fixes, minor releases add compatible capabilities (and carry pre-`1.0.0` breaking changes), and major releases break the stable contract after `1.0.0`.
- Before choosing the exact version, creating a release PR, creating a tag, or pushing a tag, confirm the version and release scope with the operator. A completed PR or green CI does not authorize publishing. The release workflow requires the protected `release` environment and rejects tags that do not point to the exact current `main` commit. Repository administration must protect `v*` tags and configure approval on that environment.
- From an up-to-date `main`, run the validation relevant to the release and push the exact authorized `vX.Y.Z` tag. The tag workflow validates the release and runs GoReleaser.

Notes & next steps
- Current implementation is a prototype: watches use dynamic client and basic list-then-watch logic with in-memory snapshots and periodic reconciliation.
- It supports: pods, deployments, statefulsets, replicasets, services, jobs, cronjobs, horizontal pod autoscalers, configmaps, secrets, serviceaccounts, poddisruptionbudgets, networkpolicies, Istio VirtualServices, events, and read-only Helm releases.
- Logs are supported for pods and deployments. Pod logs stream every container in the selected pod. Deployment logs watch all currently matching pods, start following new matching pods, stop following removed pods, and group output by container name with pod-name prefixes.
- Helm releases are listed from the selected context's configured namespace only. The backend watches Helm-looking Secrets and ConfigMaps as invalidation signals, then refreshes with Helm's list/history actions. This supports the default Helm secrets storage driver and Helm configmap storage.
- Improvements: add informer factories, backpressure, per-resource rate limiting, authentication fallback, UI filters, and optional persisted snapshots.

Troubleshooting & operational notes
- Logs: run the backend interactively with `go run .` to see structured slog output on stderr (recommended). Console logs use `dvgoutils/logging/colour` to enable colour automatically for terminals; redirected output stays plain. Set a non-empty `NO_COLOR` or `TERM=dumb` to disable automatic colour. Watch/subscription open/close, forbidden access, and reconnect conditions are logged with cluster, namespace, and resource fields.

- gke / gcloud auth: contexts that use `gke-gcloud-auth-plugin` require the plugin and `gcloud` credentials accessible to the Go process. Install the plugin with `gcloud components install gke-gcloud-auth-plugin` when needed, then run `gcloud auth login` before starting the backend so the exec plugin can obtain tokens.

- kubeconfig loading: the backend uses client-go default loading rules, so it honors `$KUBECONFIG` including multiple files separated by the OS path-list separator (`:` on macOS/Linux) and falls back to `~/.kube/config`.

- Snapshot cache behavior: the backend maintains an in-memory snapshot per (context,resource,namespace). For Kubernetes resource streams, a new browser subscription receives a complete SNAPSHOT that reconciles the live resource set, including when it is empty. Rows missing from a snapshot are shown crossed out for five seconds before removal. The snapshot is memory-resident and lost when the server restarts.

- Reconnect behavior for Kubernetes resource streams: watches are namespaced (per-context default namespace) to match RBAC-limited users. The server lists current state before every Kubernetes watch connection and reconciles active watches every ten minutes. Each list establishes the resourceVersion for the following watch. Complete snapshots reconcile browser state on SSE reconnect and after reconciliation; missing resources enter the same five-second removal grace period as explicit deletions; full subscriber queues are replaced with a current snapshot rather than silently dropping deletions. Forbidden list/watch failures are treated as terminal for that subscription and surfaced to the UI.

- Helm RBAC: the Helm releases view needs list/watch permissions for Secrets and ConfigMaps in the configured namespace, plus read access compatible with Helm list/history for whichever Helm storage driver is in use. Missing Secret or ConfigMap permissions are surfaced in the UI and backend logs.

- Secret visibility: kube-watch intentionally renders Kubernetes Secret objects, including `data` and `stringData`, in the details YAML for users whose current kubeconfig context is authorized to read them. This is part of the local/operator inspection use case. Treat the browser session as sensitive, do not share it broadly, and do not copy Secret contents into issues, logs, commits, or third-party systems.

- Interactive terminals: select a Pod or Deployment, open **Terminal**, choose a running pod/container, and click **Connect**. The default executable is `/bin/sh`; change **Shell executable** to `/bin/bash` or another executable present in the container. This field is an executable name/path, without command arguments. Keyboard input (including Ctrl+C), terminal output, and resizing are streamed through the backend using the selected kubeconfig credentials; no local `kubectl` executable is needed. Maximizing/restoring the details panel preserves the connection. **Disconnect**, leaving the Terminal tab, closing details, changing the selected resource/context, or closing the browser ends the connection. Connections are not automatically retried or resumable; another Connect starts a new shell. A lost connection does not guarantee every remote process has stopped.
- Terminal requirements: the container must be running and contain the requested shell. The kubeconfig user needs access to read the selected Pod and execute `pods/exec` (typically `create`, and `get` for WebSocket transport). Deployment selection also requires `get` on deployments and `list` on ReplicaSets and pods in the context namespace. Only running regular containers are offered; terminated/init containers and debug-container creation are not supported. Use **Refresh targets** after a rollout or container restart. Missing shells and exec/RBAC failures are shown in the terminal panel. Terminals can modify workloads with the operator's existing privileges; no permissions are granted by kube-watch.
- Terminal transport: `GET /api/terminal/{context}/{pods|deployments}/{namespace}/{name}` lists available targets; a WebSocket upgrade to the same endpoint opens the selected pod UID/container and shell. Targets and deployment ownership are checked again on connect, and the namespace must match the kubeconfig context. WebSocket origins are limited to the served UI and the explicit Vite development origins on loopback port 5173. Sessions and terminal output are not persisted, and input/output are not written to backend logs.

- Log streaming: `/logs/{context}/{resource}/{namespace}/{name}?tailLines=200` streams Server-Sent Events for pod/deployment logs. The UI lets you change `tailLines` up to 5000 and keeps following live output.

- Self-update: on macOS/Linux, `kube-watch selfupdate` checks `https://github.com/davidvanlaatum/kube-watch/releases/latest`, selects the archive matching the current OS/architecture, verifies the SHA-256 checksum from the release, and swaps the running executable path. If installed in a protected directory, rerun with the permissions required to replace that file. Windows self-update is not supported; replace `kube-watch.exe` manually from the latest release archive.

Agent / operator instructions
- Start backend interactively:
  go mod tidy
  go run .

- Start frontend for local testing:
  cd web
  npm install
  npm run dev

- Playwright tests start the Vite dev server automatically and mock API/SSE responses for deterministic UI coverage.
- `npm run test:unit:coverage` runs the Vitest suite with V8 coverage, prints a text summary, writes an HTML report to `web/coverage/`, and enforces provisional minimums of 50% statements/lines, 40% functions, and 35% branches. Playwright coverage remains a separate browser-test concern.

Next planned improvements include CLI flags for log level, snapshot persistence, and multi-namespace selection.

### CPU and memory trends

Pods and Deployments show sortable CPU (millicores) and memory (MiB/GiB) columns with 15-minute sparklines. Each usage value includes its limit and percentage used, falling back to the request when no complete limit is configured. The label identifies the baseline; partially configured allocations are marked partial and percentages are omitted when allocation or usage coverage is incomplete. Values and sparklines share a line when the column has room, with the sparkline wrapping underneath in narrower columns.

Select a row and open **Metrics** for larger charts, sampled values on hover, configured request/limit reference lines with labelled colour swatches, and container or pod breakdowns. Equal request and limit values share one dashed line so their patterns do not overlap. The panel can be maximized like the other detail tabs.

Deployments have a **Pod aggregation** selector in both the list controls and Metrics tab: Sum, Average (default), Minimum, and Maximum across reporting pods. It changes current values, sorting, sparklines, and detail charts immediately using the same collected samples. CPU and memory extrema are independent; their current allocation comparisons/reference lines follow the pod supplying each value. Average usage uses reporting pods, while average allocation references use all owned pods. Incomplete reporting suppresses percentages and leaves gaps in all four history series.

Metrics use the Kubernetes Metrics API, the source behind `kubectl top`. The active kubeconfig user needs `list` on `pods.metrics.k8s.io` and core `pods` in the context's namespace. Deployment metrics additionally need `list` on `replicasets.apps` and `deployments.apps`. kube-watch does not install Metrics Server or change RBAC. Missing API access is shown as a warning while the resource list remains usable. Failed HTTP requests include the backend response detail in the warning and browser console. Backend logs record request failures with context, resource, elapsed time, and error, and collection failures with context and namespace; normal browser cancellations stay quiet. Each Kubernetes API call has a 10-second timeout; the overall metrics request has 45 seconds for collection and shared-refresh waiting. A deployment refresh uses two bounded pairs: pods alongside pod metrics, then ReplicaSets alongside deployments. At most two Kubernetes API requests run concurrently per context, shared across browser clients.

The browser polls `/api/metrics/{context}/{pods|deployments}` every 15 seconds while a supported view is open. The backend shares pod readings across clients and views, refreshing at most once every 15 seconds per context. Deployment ownership follows Deployment → ReplicaSet → Pod, including both ReplicaSets during rolling updates. Deployment totals and averages include fully reporting pods, with reporting coverage shown explicitly; pod totals can be partial when a container is missing. Missing readings display `—`, partial totals carry `*`, and samples older than one minute are excluded. CPU is a measurement-window average and memory is working-set usage. Configured requests/limits are summed; missing limits do not mean zero or that the workload is bounded by the displayed sum.

History is collected on demand, held only in backend memory, capped at 61 samples per workload and the last 15 minutes, and reset on restart or idle context eviction. Closing the view stops polling; revisiting an active backend can reuse retained samples. Charts show gaps for missing or incomplete samples and collection interruptions. Pod UID changes start new histories, and repeated source timestamps do not create extra samples. Deployment sampling tracks every owned pod’s timestamp, so changed minimum/maximum values are retained even when the total and oldest timestamp stay unchanged. Historical data from before collection is unavailable. No charting library, metrics client dependency, database, or Prometheus setup is required.

![CPU and memory metrics tab](docs/screenshots/metrics.png)

[Dark theme metrics screenshot](docs/screenshots/metrics-dark.png)

![Deployment aggregation selector](docs/screenshots/deployment-overview.png)

[Deployment metrics detail](docs/screenshots/deployment-metrics.png) · [Dark deployment overview](docs/screenshots/deployment-overview-dark.png) · [Dark deployment metrics](docs/screenshots/deployment-metrics-dark.png)

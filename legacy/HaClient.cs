using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace DoorbellOverlay;

/// <summary>
/// Minimal Home Assistant WebSocket client: authenticates with a long-lived token,
/// watches entities for state changes, and lets callers send commands and subscriptions
/// (used for WebRTC signalling). Reconnects automatically.
/// </summary>
public sealed class HaClient
{
    readonly Uri _baseUri;
    readonly string _token;
    readonly HttpClient _http;

    ClientWebSocket? _ws;
    int _nextId;
    readonly SemaphoreSlim _sendLock = new(1, 1);
    readonly ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> _pending = new();
    readonly ConcurrentDictionary<int, Action<JsonElement>> _subscriptions = new();
    readonly Dictionary<string, string> _lastStates = new();

    public event Action<string>? StatusChanged;
    public bool IsConnected { get; private set; }

    public HaClient(string baseUrl, string token)
    {
        _baseUri = new Uri(baseUrl.TrimEnd('/') + "/");
        _token = token;
        _http = new HttpClient { BaseAddress = _baseUri, Timeout = TimeSpan.FromSeconds(15) };
        _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
    }

    Uri WsUri
    {
        get
        {
            var b = new UriBuilder(new Uri(_baseUri, "api/websocket"));
            b.Scheme = _baseUri.Scheme == "https" ? "wss" : "ws";
            return b.Uri;
        }
    }

    // ------------------------------------------------------------------ run loop

    /// <summary>Connects, watches the entities, and keeps reconnecting until cancelled or the token is rejected.</summary>
    public async Task RunAsync(string[] watchEntities, Action<string, string> onStateChanged, CancellationToken ct)
    {
        int[] backoff = { 2, 5, 10, 30, 60 };
        int attempt = 0;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                StatusChanged?.Invoke("Connecting...");
                var result = await ConnectAndAuthAsync(ct);
                if (result == AuthResult.Invalid)
                {
                    StatusChanged?.Invoke("Token rejected - check Settings");
                    return;
                }

                attempt = 0;
                IsConnected = true;
                StatusChanged?.Invoke("Connected");

                var readTask = ReadLoopAsync(ct);
                var pingTask = PingLoopAsync(ct);

                await SubscribeAsync(new JsonObject
                {
                    ["type"] = "subscribe_entities",
                    ["entity_ids"] = new JsonArray(watchEntities.Select(e => (JsonNode)e).ToArray())
                }, ev => HandleEntityEvent(ev, onStateChanged));

                await Task.WhenAny(readTask, pingTask);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                StatusChanged?.Invoke("Can't reach Home Assistant: " + ex.Message);
            }
            finally
            {
                IsConnected = false;
                Teardown();
            }

            if (ct.IsCancellationRequested) break;
            StatusChanged?.Invoke("Disconnected - retrying");
            try { await Task.Delay(TimeSpan.FromSeconds(backoff[Math.Min(attempt++, backoff.Length - 1)]), ct); }
            catch (OperationCanceledException) { break; }
        }
        Teardown();
    }

    enum AuthResult { Ok, Invalid }

    async Task<AuthResult> ConnectAndAuthAsync(CancellationToken ct)
    {
        var ws = new ClientWebSocket();
        ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
        using (var connectCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
        {
            connectCts.CancelAfter(TimeSpan.FromSeconds(15));
            await ws.ConnectAsync(WsUri, connectCts.Token);
        }
        _ws = ws;

        using var hello = await ReceiveAsync(ws, ct) ?? throw new IOException("Connection closed");
        if (hello.RootElement.GetProperty("type").GetString() != "auth_required")
            throw new IOException("Unexpected greeting from Home Assistant");

        await SendRawAsync(new JsonObject { ["type"] = "auth", ["access_token"] = _token }, ct);
        using var reply = await ReceiveAsync(ws, ct) ?? throw new IOException("Connection closed");
        var type = reply.RootElement.GetProperty("type").GetString();
        return type == "auth_ok" ? AuthResult.Ok : AuthResult.Invalid;
    }

    async Task ReadLoopAsync(CancellationToken ct)
    {
        var ws = _ws!;
        while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
        {
            using var doc = await ReceiveAsync(ws, ct);
            if (doc is null) break;
            Dispatch(doc.RootElement);
        }
    }

    async Task PingLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            await Task.Delay(TimeSpan.FromSeconds(30), ct);
            try { await CallAsync(new JsonObject { ["type"] = "ping" }, TimeSpan.FromSeconds(10)); }
            catch { return; } // ends the session; RunAsync reconnects
        }
    }

    void Dispatch(JsonElement msg)
    {
        if (!msg.TryGetProperty("id", out var idProp) || idProp.ValueKind != JsonValueKind.Number) return;
        int id = idProp.GetInt32();
        var type = msg.GetProperty("type").GetString();

        if (type == "event")
        {
            if (_subscriptions.TryGetValue(id, out var handler))
            {
                try { handler(msg.GetProperty("event").Clone()); } catch { }
            }
            return;
        }

        if (type is "result" or "pong")
        {
            if (!_pending.TryRemove(id, out var tcs)) return;
            if (type == "pong" || (msg.TryGetProperty("success", out var ok) && ok.GetBoolean()))
            {
                tcs.TrySetResult(msg.TryGetProperty("result", out var r) ? r.Clone() : default);
            }
            else
            {
                string err = "Request failed";
                if (msg.TryGetProperty("error", out var e) && e.TryGetProperty("message", out var m))
                    err = m.GetString() ?? err;
                tcs.TrySetException(new InvalidOperationException(err));
            }
        }
    }

    void HandleEntityEvent(JsonElement ev, Action<string, string> onStateChanged)
    {
        // Initial snapshot: remember states without firing (a ring that happened while
        // we were disconnected shouldn't pop up the camera later).
        if (ev.TryGetProperty("a", out var added))
        {
            foreach (var p in added.EnumerateObject())
                if (p.Value.TryGetProperty("s", out var s)) _lastStates[p.Name] = s.GetString() ?? "";
        }

        if (ev.TryGetProperty("c", out var changed))
        {
            foreach (var p in changed.EnumerateObject())
            {
                if (!p.Value.TryGetProperty("+", out var plus) || !plus.TryGetProperty("s", out var s)) continue;
                var newState = s.GetString() ?? "";
                _lastStates.TryGetValue(p.Name, out var old);
                _lastStates[p.Name] = newState;
                if (newState == old || newState is "unavailable" or "unknown" or "") continue;
                onStateChanged(p.Name, newState);
            }
        }
    }

    // ------------------------------------------------------------------ commands

    public async Task<JsonElement> CallAsync(JsonObject msg, TimeSpan? timeout = null)
    {
        var ws = _ws;
        if (ws is null || ws.State != WebSocketState.Open) throw new InvalidOperationException("Not connected to Home Assistant");
        int id = Interlocked.Increment(ref _nextId);
        msg["id"] = id;
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;
        await SendRawAsync(msg, CancellationToken.None);
        var t = timeout ?? TimeSpan.FromSeconds(20);
        var done = await Task.WhenAny(tcs.Task, Task.Delay(t));
        if (done != tcs.Task)
        {
            _pending.TryRemove(id, out _);
            throw new TimeoutException("Home Assistant didn't answer");
        }
        return await tcs.Task;
    }

    /// <summary>Starts a subscription; returns its id (pass to Unsubscribe).</summary>
    public async Task<int> SubscribeAsync(JsonObject msg, Action<JsonElement> onEvent)
    {
        var ws = _ws;
        if (ws is null || ws.State != WebSocketState.Open) throw new InvalidOperationException("Not connected to Home Assistant");
        int id = Interlocked.Increment(ref _nextId);
        msg["id"] = id;
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pending[id] = tcs;
        _subscriptions[id] = onEvent; // events can arrive before the result
        await SendRawAsync(msg, CancellationToken.None);
        var done = await Task.WhenAny(tcs.Task, Task.Delay(TimeSpan.FromSeconds(20)));
        if (done != tcs.Task)
        {
            _pending.TryRemove(id, out _);
            _subscriptions.TryRemove(id, out _);
            throw new TimeoutException("Home Assistant didn't answer");
        }
        try { await tcs.Task; }
        catch { _subscriptions.TryRemove(id, out _); throw; }
        return id;
    }

    public async Task UnsubscribeAsync(int subscriptionId)
    {
        if (!_subscriptions.TryRemove(subscriptionId, out _)) return;
        try
        {
            await CallAsync(new JsonObject { ["type"] = "unsubscribe_events", ["subscription"] = subscriptionId },
                TimeSpan.FromSeconds(5));
        }
        catch { }
    }

    public async Task<(byte[] Bytes, string ContentType)> GetCameraSnapshotAsync(string cameraEntity)
    {
        using var resp = await _http.GetAsync($"api/camera_proxy/{cameraEntity}");
        resp.EnsureSuccessStatusCode();
        var bytes = await resp.Content.ReadAsByteArrayAsync();
        return (bytes, resp.Content.Headers.ContentType?.MediaType ?? "image/jpeg");
    }

    // ------------------------------------------------------------------ one-off test

    /// <summary>Connects once, checks the token, and returns all entity ids. Used by the Settings window.</summary>
    public static async Task<List<string>> TestAsync(string baseUrl, string token)
    {
        var client = new HaClient(baseUrl, token);
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            if (await client.ConnectAndAuthAsync(cts.Token) == AuthResult.Invalid)
                throw new InvalidOperationException("Home Assistant rejected the token.");
            var read = client.ReadLoopAsync(cts.Token);
            var states = await client.CallAsync(new JsonObject { ["type"] = "get_states" });
            return states.EnumerateArray()
                .Select(s => s.GetProperty("entity_id").GetString() ?? "")
                .Where(s => s != "")
                .OrderBy(s => s)
                .ToList();
        }
        finally { client.Teardown(); }
    }

    // ------------------------------------------------------------------ plumbing

    async Task SendRawAsync(JsonObject msg, CancellationToken ct)
    {
        var ws = _ws ?? throw new InvalidOperationException("Not connected");
        var bytes = Encoding.UTF8.GetBytes(msg.ToJsonString());
        await _sendLock.WaitAsync(ct);
        try { await ws.SendAsync(bytes, WebSocketMessageType.Text, true, ct); }
        finally { _sendLock.Release(); }
    }

    static async Task<JsonDocument?> ReceiveAsync(ClientWebSocket ws, CancellationToken ct)
    {
        var buffer = new byte[16 * 1024];
        using var ms = new MemoryStream();
        WebSocketReceiveResult r;
        do
        {
            r = await ws.ReceiveAsync(buffer, ct);
            if (r.MessageType == WebSocketMessageType.Close) return null;
            ms.Write(buffer, 0, r.Count);
        } while (!r.EndOfMessage);
        return JsonDocument.Parse(ms.ToArray());
    }

    void Teardown()
    {
        var ws = _ws;
        _ws = null;
        foreach (var kv in _pending)
            kv.Value.TrySetException(new IOException("Disconnected from Home Assistant"));
        _pending.Clear();
        _subscriptions.Clear();
        try { ws?.Abort(); ws?.Dispose(); } catch { }
    }

    public void Dispose()
    {
        Teardown();
        _http.Dispose();
    }
}

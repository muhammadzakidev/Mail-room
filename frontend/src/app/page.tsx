"use client";

import { useEffect, useState } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";

type Tab = "overview" | "emails" | "broadcasts" | "audiences" | "templates" | "webhooks" | "keys";

interface Account {
  id: string;
  name: string;
  dailyQuota: number;
}

interface EmailRow {
  id: string;
  from: string;
  to: string;
  subject: string;
  status: string;
  sentAt: string | null;
  error: string | null;
  createdAt: string;
  events?: Array<{ id: string; type: string; createdAt: string; metadata?: Record<string, unknown> }>;
}

interface BroadcastRow {
  id: string;
  from: string;
  status: string;
  sentCount: number;
  createdAt: string;
  stats?: { sent: number; opened: number; clicked: number };
}

interface AudienceRow {
  id: string;
  name: string;
  createdAt: string;
}

interface TemplateRow {
  id: string;
  name: string;
  subject: string;
  html: string;
  createdAt: string;
}

interface WebhookRow {
  id: string;
  url: string;
  eventTypes: string[];
  createdAt: string;
}

interface DeliveryRow {
  id: string;
  status: string;
  attempts: number;
  lastResponseCode: number | null;
  updatedAt: string;
}

interface ApiKeyRow {
  id: string;
  prefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface ImportProgress {
  id: string;
  status: string;
  progress: number;
  totalRows: number;
  invalidRows: number;
}

export default function DashboardPage() {
  const [apiKey, setApiKey] = useState("");
  const [inputKey, setInputKey] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [account, setAccount] = useState<Account | null>(null);

  const [emails, setEmails] = useState<EmailRow[]>([]);
  const [selectedEmail, setSelectedEmail] = useState<EmailRow | null>(null);
  const [statusFilter, setStatusFilter] = useState("all");

  const [broadcasts, setBroadcasts] = useState<BroadcastRow[]>([]);
  const [audiences, setAudiences] = useState<AudienceRow[]>([]);
  const [templates, setTemplates] = useState<TemplateRow[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookRow[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [selectedWebhookId, setSelectedWebhookId] = useState<string | null>(null);
  const [apiKeys, setApiKeys] = useState<ApiKeyRow[]>([]);

  const [notice, setNotice] = useState<{ type: "success" | "warning" | "error"; text: string } | null>(null);
  const [newKeyOnce, setNewKeyOnce] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Quick Send form
  const [sendFrom, setSendFrom] = useState("hello@mailroom.test");
  const [sendTo, setSendTo] = useState("user@example.com");
  const [sendSubject, setSendSubject] = useState("Hello from Mailroom");
  const [sendHtml, setSendHtml] = useState("<h1>Welcome!</h1><p>Visit <a href=\"https://example.com\">our site</a>.</p>");

  // New Template form
  const [tplName, setTplName] = useState("");
  const [tplSubject, setTplSubject] = useState("Hello {{first_name}}");
  const [tplHtml, setTplHtml] = useState("<p>Hi {{first_name}}, welcome aboard!</p>");

  // New Audience & CSV upload
  const [audName, setAudName] = useState("");
  const [uploadAudId, setUploadAudId] = useState("");
  const [activeImport, setActiveImport] = useState<ImportProgress | null>(null);

  // New Broadcast form
  const [bcAudId, setBcAudId] = useState("");
  const [bcTplId, setBcTplId] = useState("");
  const [bcFrom, setBcFrom] = useState("news@mailroom.test");

  // New Webhook form
  const [whUrl, setWhUrl] = useState("http://webhook-sink:4000/webhook");
  const [whSecretOnce, setWhSecretOnce] = useState<string | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem("mailroom_api_key");
    if (saved) {
      setApiKey(saved);
      setInputKey(saved);
    }
  }, []);

  async function apiFetch(path: string, init?: RequestInit) {
    const res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: {
        ...(init?.headers || {}),
        Authorization: `Bearer ${apiKey}`,
      },
    });
    return res;
  }

  async function loadAll(key = apiKey) {
    if (!key) return;
    setLoading(true);
    const headers = { Authorization: `Bearer ${key}` };

    try {
      const [meRes, emRes, bcRes, audRes, tplRes, whRes, keysRes] = await Promise.all([
        fetch(`${API_URL}/v1/me`, { headers }),
        fetch(`${API_URL}/v1/emails`, { headers }),
        fetch(`${API_URL}/v1/broadcasts`, { headers }),
        fetch(`${API_URL}/v1/audiences`, { headers }),
        fetch(`${API_URL}/v1/templates`, { headers }),
        fetch(`${API_URL}/v1/webhooks`, { headers }),
        fetch(`${API_URL}/v1/api-keys`, { headers }),
      ]);

      if (!meRes.ok) {
        setNotice({ type: "error", text: "Invalid API key. Please reconnect or create a demo account." });
        setLoading(false);
        return;
      }

      const meData = await meRes.json();
      const emData = await emRes.json();
      const bcData = await bcRes.json();
      const audData = await audRes.json();
      const tplData = await tplRes.json();
      const whData = await whRes.json();
      const keysData = await keysRes.json();

      // Load live stats for up to 10 broadcasts
      const bcWithStats: BroadcastRow[] = await Promise.all(
        (bcData.data || []).slice(0, 10).map(async (bc: BroadcastRow) => {
          const r = await fetch(`${API_URL}/v1/broadcasts/${bc.id}`, { headers });
          return r.ok ? await r.json() : bc;
        })
      );

      setAccount(meData.account);
      setEmails(emData.data || []);
      setBroadcasts(bcWithStats);
      setAudiences(audData.data || []);
      setTemplates(tplData.data || []);
      setWebhooks(whData.data || []);
      setApiKeys(keysData.data || []);

      if (!uploadAudId && audData.data?.[0]) setUploadAudId(audData.data[0].id);
      if (!bcAudId && audData.data?.[0]) setBcAudId(audData.data[0].id);
      if (!bcTplId && tplData.data?.[0]) setBcTplId(tplData.data[0].id);
    } catch {
      setNotice({ type: "error", text: "Cannot reach Mailroom API on " + API_URL });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (apiKey) loadAll(apiKey);
  }, [apiKey]);

  // Connect existing key
  function handleConnect() {
    const trimmed = inputKey.trim();
    if (!trimmed) return;
    localStorage.setItem("mailroom_api_key", trimmed);
    setApiKey(trimmed);
    setNotice(null);
  }

  // Create Demo Account
  async function handleCreateDemoAccount() {
    setNotice(null);
    const res = await fetch(`${API_URL}/v1/accounts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Mailroom Demo Workspace", dailyQuota: 100 }),
    });
    if (!res.ok) {
      setNotice({ type: "error", text: "Failed to create demo account" });
      return;
    }
    const data = await res.json();
    const key = data.apiKey.key;
    localStorage.setItem("mailroom_api_key", key);
    setApiKey(key);
    setInputKey(key);
    setNewKeyOnce(key);
    setNotice({ type: "success", text: "Demo account created! Your API key is shown below (save it)." });
  }

  function handleDisconnect() {
    localStorage.removeItem("mailroom_api_key");
    setApiKey("");
    setAccount(null);
    setNewKeyOnce(null);
  }

  // Send quick email
  async function handleQuickSend(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch("/v1/emails", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from: sendFrom, to: sendTo, subject: sendSubject, html: sendHtml }),
    });
    const data = await res.json();
    if (!res.ok) {
      setNotice({ type: "error", text: data.error || "Failed to send email" });
      return;
    }
    setNotice({ type: "success", text: `Email queued (${data.id}). Check Mailpit on port 8025!` });
    setTimeout(() => loadAll(), 1200);
  }

  // Inspect email timeline
  async function handleInspectEmail(id: string) {
    const res = await apiFetch(`/v1/emails/${id}`);
    if (res.ok) setSelectedEmail(await res.json());
  }

  // Create template
  async function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch("/v1/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: tplName, subject: tplSubject, html: tplHtml }),
    });
    if (res.ok) {
      setTplName("");
      setNotice({ type: "success", text: "Template created!" });
      loadAll();
    }
  }

  // Create audience
  async function handleCreateAudience(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch("/v1/audiences", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: audName }),
    });
    if (res.ok) {
      setAudName("");
      setNotice({ type: "success", text: "Audience created!" });
      loadAll();
    }
  }

  // Upload CSV and poll progress
  async function handleCsvUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !uploadAudId) return;

    const form = new FormData();
    form.append("file", file);

    const res = await apiFetch(`/v1/audiences/${uploadAudId}/imports`, {
      method: "POST",
      body: form,
    });
    const data = await res.json();
    if (!res.ok) {
      setNotice({ type: "error", text: data.error || "CSV upload failed" });
      return;
    }

    const importId = data.importId;
    setActiveImport({ id: importId, status: "queued", progress: 0, totalRows: 0, invalidRows: 0 });

    const timer = setInterval(async () => {
      const r = await apiFetch(`/v1/imports/${importId}`);
      if (!r.ok) return;
      const st: ImportProgress = await r.json();
      setActiveImport(st);
      if (st.status === "completed" || st.status === "failed") {
        clearInterval(timer);
        setNotice({
          type: st.status === "completed" ? "success" : "error",
          text: `CSV import ${st.status}: ${st.totalRows} rows processed, ${st.invalidRows} invalid.`,
        });
      }
    }, 500);
  }

  // Create & Send Broadcast
  async function handleCreateAndSendBroadcast(e: React.FormEvent) {
    e.preventDefault();
    if (!bcAudId || !bcTplId) {
      setNotice({ type: "warning", text: "Create an audience and a template first." });
      return;
    }
    const createRes = await apiFetch("/v1/broadcasts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ audienceId: bcAudId, templateId: bcTplId, from: bcFrom }),
    });
    const bc = await createRes.json();
    if (!createRes.ok) {
      setNotice({ type: "error", text: bc.error || "Failed to create broadcast" });
      return;
    }
    await apiFetch(`/v1/broadcasts/${bc.id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    setNotice({ type: "success", text: `Broadcast ${bc.id.slice(0, 8)} queued for fan-out!` });
    setTimeout(() => loadAll(), 1500);
  }

  // Create Webhook
  async function handleCreateWebhook(e: React.FormEvent) {
    e.preventDefault();
    const res = await apiFetch("/v1/webhooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: whUrl,
        eventTypes: ["email.sent", "email.bounced", "email.opened", "email.clicked"],
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setWhSecretOnce(data.secret);
      setNotice({ type: "success", text: "Webhook endpoint registered!" });
      loadAll();
    } else {
      setNotice({ type: "error", text: data.error || "Failed to create webhook" });
    }
  }

  async function handleLoadDeliveries(webhookId: string) {
    setSelectedWebhookId(webhookId);
    const res = await apiFetch(`/v1/webhooks/${webhookId}/deliveries`);
    if (res.ok) {
      const data = await res.json();
      setDeliveries(data.data || []);
    }
  }

  // API Keys
  async function handleCreateApiKey() {
    const res = await apiFetch("/v1/api-keys", { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      setNewKeyOnce(data.key);
      loadAll();
    }
  }

  async function handleRevokeKey(id: string) {
    await apiFetch(`/v1/api-keys/${id}`, { method: "DELETE" });
    loadAll();
  }

  // KPI calculations
  const totalSent = emails.filter((e) => e.status === "sent").length;
  const totalBounced = emails.filter((e) => e.status === "bounced" || e.status === "failed").length;
  const totalOpens = broadcasts.reduce((sum, b) => sum + (b.stats?.opened ?? 0), 0);
  const totalClicks = broadcasts.reduce((sum, b) => sum + (b.stats?.clicked ?? 0), 0);
  const filteredEmails = statusFilter === "all" ? emails : emails.filter((e) => e.status === statusFilter);

  // Onboarding connect screen if no API key saved
  if (!apiKey) {
    return (
      <div className="connect-screen">
        <div className="connect-box">
          <div className="row" style={{ marginBottom: 18 }}>
            <div className="brand-icon">M</div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 18 }}>Mailroom</div>
              <div style={{ fontSize: 12, color: "#64748b" }}>Transactional &amp; Broadcast Email Platform</div>
            </div>
          </div>

          {notice && <div className={`banner ${notice.type}`}>{notice.text}</div>}

          <div className="field" style={{ marginBottom: 12 }}>
            <label>Connect with API Key</label>
            <input
              placeholder="mr_live_..."
              value={inputKey}
              onChange={(e) => setInputKey(e.target.value)}
            />
          </div>

          <div className="row" style={{ marginBottom: 16 }}>
            <button className="btn btn-primary" style={{ flex: 1, justifyContent: "center" }} onClick={handleConnect}>
              Connect Workspace
            </button>
          </div>

          <div style={{ textAlign: "center", fontSize: 12, color: "#94a3b8", margin: "12px 0" }}>
            — or start fresh —
          </div>

          <button
            className="btn btn-secondary"
            style={{ width: "100%", justifyContent: "center" }}
            onClick={handleCreateDemoAccount}
          >
            Create Demo Account
          </button>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: Tab; label: string }> = [
    { id: "overview", label: "Overview" },
    { id: "emails", label: "Email Log" },
    { id: "broadcasts", label: "Broadcasts" },
    { id: "audiences", label: "Audiences & CSV" },
    { id: "templates", label: "Templates" },
    { id: "webhooks", label: "Webhooks" },
    { id: "keys", label: "API Keys" },
  ];

  return (
    <div className="shell">
      {/* Dark Sidebar */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">M</div>
          <div>
            <div className="brand-title">Mailroom</div>
            <div className="brand-sub">{account?.name || "Connected"}</div>
          </div>
        </div>

        <nav className="nav">
          {navItems.map((item) => (
            <button
              key={item.id}
              className={`nav-item ${tab === item.id ? "active" : ""}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <a className="ext-link" href="http://localhost:8025" target="_blank" rel="noreferrer">
            <span>Mailpit Inbox</span>
            <span>:8025 ↗</span>
          </a>
          <a className="ext-link" href="http://localhost:3000/admin/queues" target="_blank" rel="noreferrer">
            <span>Bull Board Queues</span>
            <span>/admin ↗</span>
          </a>
          <button
            className="nav-item"
            style={{ color: "#f87171", marginTop: 6 }}
            onClick={handleDisconnect}
          >
            Disconnect Key
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="main">
        <header className="topbar">
          <h1>{navItems.find((n) => n.id === tab)?.label}</h1>
          <div className="row">
            {account && (
              <span className="badge active">Quota: {account.dailyQuota}/day</span>
            )}
            <button className="btn btn-secondary btn-sm" onClick={() => loadAll()} disabled={loading}>
              {loading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        </header>

        <div className="content">
          {notice && (
            <div className={`banner ${notice.type}`}>
              <span>{notice.text}</span>
              <button className="btn btn-secondary btn-sm" onClick={() => setNotice(null)}>
                Dismiss
              </button>
            </div>
          )}

          {newKeyOnce && (
            <div className="banner warning">
              <div>
                <strong>Save this API key (shown once):</strong> <code>{newKeyOnce}</code>
              </div>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => navigator.clipboard.writeText(newKeyOnce)}
              >
                Copy
              </button>
            </div>
          )}

          {/* OVERVIEW TAB */}
          {tab === "overview" && (
            <>
              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">Emails Sent</div>
                  <div className="kpi-value">{totalSent}</div>
                  <div className="kpi-sub">Recent 50 emails</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Bounced / Failed</div>
                  <div className="kpi-value">{totalBounced}</div>
                  <div className="kpi-sub">Auto-suppressed on bounce</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Broadcast Opens</div>
                  <div className="kpi-value">{totalOpens}</div>
                  <div className="kpi-sub">Tracked via signed pixel</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">Broadcast Clicks</div>
                  <div className="kpi-value">{totalClicks}</div>
                  <div className="kpi-sub">Tracked via 302 redirect</div>
                </div>
              </div>

              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Quick Send Test Email</h2>
                </div>
                <form onSubmit={handleQuickSend}>
                  <div className="form-grid">
                    <div className="field">
                      <label>From</label>
                      <input value={sendFrom} onChange={(e) => setSendFrom(e.target.value)} required />
                    </div>
                    <div className="field">
                      <label>To (try someone@bounce.test for bounce drill)</label>
                      <input value={sendTo} onChange={(e) => setSendTo(e.target.value)} required />
                    </div>
                    <div className="field">
                      <label>Subject</label>
                      <input value={sendSubject} onChange={(e) => setSendSubject(e.target.value)} required />
                    </div>
                  </div>
                  <div className="field" style={{ marginBottom: 12 }}>
                    <label>HTML Body</label>
                    <textarea value={sendHtml} onChange={(e) => setSendHtml(e.target.value)} required />
                  </div>
                  <button type="submit" className="btn btn-primary">Send Email (202 Accepted)</button>
                </form>
              </section>

              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Recent Emails</h2>
                  <button className="btn btn-secondary btn-sm" onClick={() => setTab("emails")}>
                    View All
                  </button>
                </div>
                {emails.length === 0 ? (
                  <div className="empty">No emails yet. Send your first test email above!</div>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>To</th>
                          <th>Subject</th>
                          <th>Status</th>
                          <th>Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {emails.slice(0, 8).map((e) => (
                          <tr key={e.id}>
                            <td>{e.to}</td>
                            <td>{e.subject || "(template)"}</td>
                            <td><span className={`badge ${e.status}`}>{e.status}</span></td>
                            <td>{new Date(e.createdAt).toLocaleTimeString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {/* EMAIL LOG TAB */}
          {tab === "emails" && (
            <>
              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Email Log ({filteredEmails.length})</h2>
                  <div className="row">
                    {["all", "sent", "queued", "bounced", "failed", "cancelled"].map((s) => (
                      <button
                        key={s}
                        className={`btn btn-sm ${statusFilter === s ? "btn-primary" : "btn-secondary"}`}
                        onClick={() => setStatusFilter(s)}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
                {filteredEmails.length === 0 ? (
                  <div className="empty">No emails matching filter.</div>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>To</th>
                          <th>Subject</th>
                          <th>Status</th>
                          <th>Error</th>
                          <th>Created</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredEmails.map((e) => (
                          <tr key={e.id}>
                            <td>{e.to}</td>
                            <td>{e.subject || "(template)"}</td>
                            <td><span className={`badge ${e.status}`}>{e.status}</span></td>
                            <td style={{ color: "#b91c1c", fontSize: 12 }}>{e.error || "—"}</td>
                            <td>{new Date(e.createdAt).toLocaleString()}</td>
                            <td>
                              <button className="btn btn-secondary btn-sm" onClick={() => handleInspectEmail(e.id)}>
                                Timeline
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {selectedEmail && (
                <section className="card">
                  <div className="card-header">
                    <h2 className="card-title">Event Timeline — {selectedEmail.to}</h2>
                    <button className="btn btn-secondary btn-sm" onClick={() => setSelectedEmail(null)}>
                      Close
                    </button>
                  </div>
                  <p style={{ fontSize: 13, color: "#64748b", marginTop: 0 }}>
                    Email ID: <code>{selectedEmail.id}</code>
                  </p>
                  {selectedEmail.events && selectedEmail.events.length > 0 ? (
                    <table>
                      <thead>
                        <tr>
                          <th>Event</th>
                          <th>Timestamp</th>
                          <th>Metadata</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedEmail.events.map((ev) => (
                          <tr key={ev.id}>
                            <td><span className={`badge ${ev.type}`}>{ev.type}</span></td>
                            <td>{new Date(ev.createdAt).toLocaleString()}</td>
                            <td><code>{JSON.stringify(ev.metadata || {})}</code></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div className="empty">No events recorded yet.</div>
                  )}
                </section>
              )}
            </>
          )}

          {/* BROADCASTS TAB */}
          {tab === "broadcasts" && (
            <>
              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Launch New Broadcast</h2>
                </div>
                <form onSubmit={handleCreateAndSendBroadcast}>
                  <div className="form-grid">
                    <div className="field">
                      <label>Audience</label>
                      <select value={bcAudId} onChange={(e) => setBcAudId(e.target.value)} required>
                        <option value="">Select audience...</option>
                        {audiences.map((a) => (
                          <option key={a.id} value={a.id}>{a.name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Template</label>
                      <select value={bcTplId} onChange={(e) => setBcTplId(e.target.value)} required>
                        <option value="">Select template...</option>
                        {templates.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>From Address</label>
                      <input value={bcFrom} onChange={(e) => setBcFrom(e.target.value)} required />
                    </div>
                  </div>
                  <button type="submit" className="btn btn-primary">Create &amp; Send Broadcast</button>
                </form>
              </section>

              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Broadcast Stats</h2>
                </div>
                {broadcasts.length === 0 ? (
                  <div className="empty">No broadcasts sent yet.</div>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Broadcast ID</th>
                          <th>From</th>
                          <th>Status</th>
                          <th>Sent</th>
                          <th>Opened</th>
                          <th>Clicked</th>
                          <th>Created</th>
                        </tr>
                      </thead>
                      <tbody>
                        {broadcasts.map((bc) => {
                          const sent = bc.stats?.sent ?? bc.sentCount;
                          const opened = bc.stats?.opened ?? 0;
                          const clicked = bc.stats?.clicked ?? 0;
                          const openRate = sent > 0 ? Math.round((opened / sent) * 100) : 0;
                          const clickRate = sent > 0 ? Math.round((clicked / sent) * 100) : 0;
                          return (
                            <tr key={bc.id}>
                              <td><code>{bc.id.slice(0, 8)}</code></td>
                              <td>{bc.from}</td>
                              <td><span className={`badge ${bc.status}`}>{bc.status}</span></td>
                              <td><strong>{sent}</strong></td>
                              <td>{opened} <span style={{ color: "#64748b" }}>({openRate}%)</span></td>
                              <td>{clicked} <span style={{ color: "#64748b" }}>({clickRate}%)</span></td>
                              <td>{new Date(bc.createdAt).toLocaleString()}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {/* AUDIENCES & CSV TAB */}
          {tab === "audiences" && (
            <>
              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Create Audience</h2>
                </div>
                <form className="row" onSubmit={handleCreateAudience}>
                  <input
                    style={{ flex: 1 }}
                    placeholder="Audience name (e.g. Newsletter Subscribers)"
                    value={audName}
                    onChange={(e) => setAudName(e.target.value)}
                    required
                  />
                  <button type="submit" className="btn btn-primary">Create Audience</button>
                </form>
              </section>

              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Streaming CSV Import (up to 50,000 rows)</h2>
                </div>
                <div className="form-grid">
                  <div className="field">
                    <label>Target Audience</label>
                    <select value={uploadAudId} onChange={(e) => setUploadAudId(e.target.value)}>
                      <option value="">Select audience...</option>
                      {audiences.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>CSV File (columns: email, first_name, status)</label>
                    <input type="file" accept=".csv" onChange={handleCsvUpload} disabled={!uploadAudId} />
                  </div>
                </div>

                {activeImport && (
                  <div style={{ marginTop: 14, padding: 14, background: "#f8fafc", borderRadius: 8 }}>
                    <div className="row" style={{ justifyContent: "space-between" }}>
                      <span>
                        Import <code>{activeImport.id.slice(0, 8)}</code> —{" "}
                        <span className={`badge ${activeImport.status}`}>{activeImport.status}</span>
                      </span>
                      <span>
                        {activeImport.progress} rows processed ({activeImport.invalidRows} invalid)
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: activeImport.status === "completed" ? "100%" : "60%",
                        }}
                      />
                    </div>
                  </div>
                )}
              </section>

              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Your Audiences ({audiences.length})</h2>
                </div>
                {audiences.length === 0 ? (
                  <div className="empty">No audiences yet.</div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>ID</th>
                        <th>Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {audiences.map((a) => (
                        <tr key={a.id}>
                          <td><strong>{a.name}</strong></td>
                          <td><code>{a.id}</code></td>
                          <td>{new Date(a.createdAt).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          )}

          {/* TEMPLATES TAB */}
          {tab === "templates" && (
            <>
              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">New Handlebars Template</h2>
                </div>
                <form onSubmit={handleCreateTemplate}>
                  <div className="form-grid">
                    <div className="field">
                      <label>Template Name</label>
                      <input
                        placeholder="Welcome Email"
                        value={tplName}
                        onChange={(e) => setTplName(e.target.value)}
                        required
                      />
                    </div>
                    <div className="field">
                      <label>Subject (supports {"{{variables}}"})</label>
                      <input value={tplSubject} onChange={(e) => setTplSubject(e.target.value)} required />
                    </div>
                  </div>
                  <div className="field" style={{ marginBottom: 12 }}>
                    <label>HTML Source</label>
                    <textarea value={tplHtml} onChange={(e) => setTplHtml(e.target.value)} required />
                  </div>
                  <button type="submit" className="btn btn-primary">Save Template</button>
                </form>
              </section>

              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Saved Templates ({templates.length})</h2>
                </div>
                {templates.length === 0 ? (
                  <div className="empty">No templates yet.</div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Subject</th>
                        <th>ID</th>
                      </tr>
                    </thead>
                    <tbody>
                      {templates.map((t) => (
                        <tr key={t.id}>
                          <td><strong>{t.name}</strong></td>
                          <td>{t.subject}</td>
                          <td><code>{t.id}</code></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </>
          )}

          {/* WEBHOOKS TAB */}
          {tab === "webhooks" && (
            <>
              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Register Webhook Endpoint</h2>
                </div>
                <form className="row" onSubmit={handleCreateWebhook}>
                  <input
                    style={{ flex: 1 }}
                    value={whUrl}
                    onChange={(e) => setWhUrl(e.target.value)}
                    placeholder="http://webhook-sink:4000/webhook"
                    required
                  />
                  <button type="submit" className="btn btn-primary">Add Webhook</button>
                </form>
                {whSecretOnce && (
                  <div className="banner warning" style={{ marginTop: 12, marginBottom: 0 }}>
                    <span><strong>Signing Secret (save once):</strong> <code>{whSecretOnce}</code></span>
                  </div>
                )}
              </section>

              <section className="card">
                <div className="card-header">
                  <h2 className="card-title">Webhook Endpoints ({webhooks.length})</h2>
                </div>
                {webhooks.length === 0 ? (
                  <div className="empty">No webhooks registered yet.</div>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>URL</th>
                        <th>Events</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {webhooks.map((wh) => (
                        <tr key={wh.id}>
                          <td><code>{wh.url}</code></td>
                          <td>{wh.eventTypes.join(", ")}</td>
                          <td>
                            <button
                              className="btn btn-secondary btn-sm"
                              onClick={() => handleLoadDeliveries(wh.id)}
                            >
                              Deliveries
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              {selectedWebhookId && (
                <section className="card">
                  <div className="card-header">
                    <h2 className="card-title">Delivery History</h2>
                  </div>
                  {deliveries.length === 0 ? (
                    <div className="empty">No deliveries yet for this webhook.</div>
                  ) : (
                    <table>
                      <thead>
                        <tr>
                          <th>Status</th>
                          <th>Attempts</th>
                          <th>Last HTTP Code</th>
                          <th>Updated</th>
                        </tr>
                      </thead>
                      <tbody>
                        {deliveries.map((d) => (
                          <tr key={d.id}>
                            <td><span className={`badge ${d.status}`}>{d.status}</span></td>
                            <td>{d.attempts}</td>
                            <td><code>{d.lastResponseCode ?? "—"}</code></td>
                            <td>{new Date(d.updatedAt).toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              )}
            </>
          )}

          {/* API KEYS TAB */}
          {tab === "keys" && (
            <section className="card">
              <div className="card-header">
                <h2 className="card-title">API Keys ({apiKeys.length})</h2>
                <button className="btn btn-primary" onClick={handleCreateApiKey}>+ Create API Key</button>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>Prefix</th>
                    <th>Last Used</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {apiKeys.map((k) => (
                    <tr key={k.id}>
                      <td><code>{k.prefix}_••••••••</code></td>
                      <td>{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "Never"}</td>
                      <td>
                        <span className={`badge ${k.revokedAt ? "revoked" : "active"}`}>
                          {k.revokedAt ? "Revoked" : "Active"}
                        </span>
                      </td>
                      <td>
                        {!k.revokedAt && (
                          <button className="btn btn-danger btn-sm" onClick={() => handleRevokeKey(k.id)}>
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

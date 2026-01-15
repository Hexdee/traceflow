const state = {
  explorerBase: "",
};

const formatter = new Intl.NumberFormat("en-US");

const el = (id) => document.getElementById(id);

const statusPill = el("indexer-status");

function setText(id, value) {
  const node = el(id);
  if (!node) return;
  node.textContent = value ?? "—";
}

function shortHash(hash) {
  if (!hash) return "—";
  return `${hash.slice(0, 6)}...${hash.slice(-4)}`;
}

function formatNumber(value) {
  if (value === "latest") {
    return "latest";
  }
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return "—";
  }
  return formatter.format(Number(value));
}

function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString();
}

function setStatus(status) {
  statusPill.textContent = status ?? "unknown";
  statusPill.className = "status-pill";
  if (status) {
    statusPill.classList.add(status);
  }
}

function pickKeyArgs(args) {
  if (!args || typeof args !== "object") return "—";
  const keys = [
    "from",
    "to",
    "owner",
    "spender",
    "recipient",
    "sender",
    "amount",
    "value",
    "shares",
  ];
  const values = [];
  for (const key of keys) {
    if (key in args) {
      values.push(`${key}: ${args[key]}`);
    }
  }
  if (values.length === 0) {
    return JSON.stringify(args).slice(0, 60) + "…";
  }
  return values.slice(0, 3).join(" · ");
}

async function api(path) {
  const response = await fetch(path);
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  return response.json();
}

async function loadStatus() {
  const data = await api("/status");
  state.explorerBase = data.network.explorerBase || "";

  setText("network-name", data.network.name);
  setText("network-chain", data.network.chainId);
  setText("network-rpc", data.network.rpcUrl);
  setStatus(data.indexer.status);

  setText("head-block", formatNumber(data.indexer.headBlock));
  setText("target-block", formatNumber(data.indexer.targetBlock));
  setText("last-indexed", formatNumber(data.indexer.lastIndexedBlock));
  setText("lag", data.indexer.lag !== null ? `${formatNumber(data.indexer.lag)} blocks` : "—");
  setText("confirmations", formatNumber(data.indexer.confirmations));
  const logsPerSec = data.indexer.logsPerSec ?? 0;
  const blocksPerMin = data.indexer.blocksPerMin ?? 0;
  setText("throughput", `${logsPerSec.toFixed(2)} logs/sec · ${blocksPerMin.toFixed(1)} blocks/min`);
  setText("last-poll", formatTime(data.indexer.lastPollAt));
  setText("last-event", formatTime(data.indexer.lastEventAt));

  setText("base-url", window.location.origin);
}

function renderContracts(contracts) {
  const body = el("contracts-body");
  body.innerHTML = "";
  if (!contracts.length) {
    body.innerHTML = '<tr><td colspan="8">No contracts yet.</td></tr>';
    return;
  }

  contracts.forEach((contract) => {
    const row = document.createElement("tr");
    const explorerLink = state.explorerBase
      ? `${state.explorerBase}/address/${contract.address}`
      : "";
    const status = contract.last_error ? "Error" : "OK";
    row.innerHTML = `
      <td>${contract.name}</td>
      <td>${explorerLink ? `<a href="${explorerLink}" target="_blank">${shortHash(contract.address)}</a>` : shortHash(contract.address)}</td>
      <td class="mono">${shortHash(contract.abi_hash)}</td>
      <td>${formatNumber(contract.start_block)}</td>
      <td>${formatNumber(contract.last_indexed_block)}</td>
      <td>${formatNumber(contract.events_count)}</td>
      <td>${status}</td>
      <td>
        <button class="tiny" data-contract="${contract.name}">View events</button>
      </td>
    `;
    body.appendChild(row);
  });

  body.querySelectorAll("button[data-contract]").forEach((button) => {
    button.addEventListener("click", () => {
      el("filter-contract").value = button.dataset.contract || "";
      loadEvents();
    });
  });
}

async function loadContracts() {
  const data = await api("/contracts");
  renderContracts(data);
}

async function addContract() {
  const name = el("contract-name").value.trim();
  const address = el("contract-address").value.trim();
  const abi = el("contract-abi").value.trim();
  const statusEl = el("contract-status");

  if (!name || !address || !abi) {
    statusEl.textContent = "Name, address, and ABI are required.";
    return;
  }

  statusEl.textContent = "Adding contract...";
  try {
    const response = await fetch("/contracts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, address, abi }),
    });
    const data = await response.json();
    if (!response.ok) {
      statusEl.textContent = data.error ?? "Failed to add contract.";
      return;
    }
    statusEl.textContent = `Added ${data.contract.name}. Indexing begins on the next poll.`;
    el("contract-abi").value = "";
    await loadContracts();
  } catch (error) {
    statusEl.textContent = `Failed to add contract: ${error.message}`;
  }
}

async function loadSettings() {
  const data = await api("/settings");
  const settings = data.settings;
  el("setting-rpc-url").value = settings.rpcUrl ?? "";
  el("setting-chain-id").value = settings.chainId ?? "";
  el("setting-start-block").value = settings.startBlock ?? "";
  el("setting-confirmations").value = settings.confirmations ?? "";
  el("setting-poll-interval").value = settings.pollInterval ?? "";
  el("setting-log-batch").value = settings.logBatch ?? "";
  el("setting-database-url").value = settings.pendingDatabaseUrl ?? settings.databaseUrl ?? "";

  const statusEl = el("settings-status");
  if (data.restartRequired) {
    statusEl.textContent = "Database URL change pending. Restart the API/indexer to apply.";
  } else {
    statusEl.textContent = "Settings loaded. Changes apply on the next poll.";
  }
}

function renderEvents(events) {
  const body = el("events-body");
  body.innerHTML = "";
  if (!events.length) {
    body.innerHTML = '<tr><td colspan="5">No events found.</td></tr>';
    return;
  }

  events.forEach((event) => {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td>${formatNumber(event.block_number)}</td>
      <td class="mono">${shortHash(event.tx_hash)}</td>
      <td>${event.event_name}</td>
      <td>${pickKeyArgs(event.args_jsonb)}</td>
      <td>${event.contract_name}</td>
    `;
    row.addEventListener("click", () => showEventModal(event));
    body.appendChild(row);
  });
}

async function loadEvents() {
  const txHash = el("filter-tx").value.trim();
  if (txHash) {
    const data = await api(`/tx/${txHash}`);
    renderEvents(data);
    return;
  }

  const params = new URLSearchParams();
  const contract = el("filter-contract").value.trim();
  const eventName = el("filter-event").value.trim();
  const fromBlock = el("filter-from").value.trim();
  const toBlock = el("filter-to").value.trim();
  const address = el("filter-address").value.trim();

  if (contract) params.append("contract", contract);
  if (eventName) params.append("event", eventName);
  if (fromBlock) params.append("fromBlock", fromBlock);
  if (toBlock) params.append("toBlock", toBlock);
  if (address) params.append("address", address);

  const data = await api(`/events?${params.toString()}`);
  renderEvents(data);
}

function showEventModal(event) {
  const modal = el("event-modal");
  el("modal-body").textContent = JSON.stringify(event.args_jsonb, null, 2);
  el("modal-meta").textContent = `${event.event_name} · ${event.contract_name} · ${event.tx_hash}`;
  modal.classList.remove("hidden");
}

function hideEventModal() {
  el("event-modal").classList.add("hidden");
}

async function loadMetrics() {
  const data = await api("/metrics");
  const spark = el("events-spark");
  spark.innerHTML = "";
  const buckets = data.eventsPerMinute;
  const max = Math.max(...buckets.map((b) => Number(b.count)), 1);
  buckets.forEach((bucket) => {
    const bar = document.createElement("span");
    bar.style.height = `${(Number(bucket.count) / max) * 100}%`;
    spark.appendChild(bar);
  });

  const topEvents = el("top-events");
  topEvents.innerHTML = "";
  data.topEvents.forEach((item) => {
    const row = document.createElement("div");
    row.className = "bar";
    row.innerHTML = `<span>${item.event_name}</span><div style="width:${Math.min(item.count * 8, 100)}%"></div>`;
    topEvents.appendChild(row);
  });

  const topContracts = el("top-contracts");
  topContracts.innerHTML = "";
  data.topContracts.forEach((item) => {
    const row = document.createElement("div");
    row.className = "bar";
    row.innerHTML = `<span>${item.name}</span><div style="width:${Math.min(item.count * 8, 100)}%"></div>`;
    topContracts.appendChild(row);
  });
}

async function loadLogs() {
  const data = await api("/logs");
  const logsEl = el("logs");
  if (!data || (!data.indexer?.last_error && (!data.contracts || data.contracts.length === 0))) {
    logsEl.textContent = "No recent errors.";
    return;
  }

  let text = "";
  if (data.indexer?.last_error) {
    text += `Indexer: ${data.indexer.last_error}\n`;
  }
  if (data.contracts?.length) {
    data.contracts.forEach((entry) => {
      text += `${entry.name}: ${entry.last_error}\n`;
    });
  }
  logsEl.textContent = text.trim();
}

async function saveSettings() {
  const payload = {};
  const rpcUrl = el("setting-rpc-url").value.trim();
  const chainId = el("setting-chain-id").value.trim();
  const startBlock = el("setting-start-block").value.trim();
  const confirmations = el("setting-confirmations").value.trim();
  const pollInterval = el("setting-poll-interval").value.trim();
  const logBatch = el("setting-log-batch").value.trim();
  const databaseUrl = el("setting-database-url").value.trim();

  if (rpcUrl) payload.rpcUrl = rpcUrl;
  if (chainId) payload.chainId = chainId;
  if (startBlock) payload.startBlock = startBlock;
  if (confirmations) payload.confirmations = confirmations;
  if (pollInterval) payload.pollInterval = pollInterval;
  if (logBatch) payload.logBatch = logBatch;
  if (databaseUrl) payload.databaseUrl = databaseUrl;

  const statusEl = el("settings-status");
  if (Object.keys(payload).length === 0) {
    statusEl.textContent = "Nothing to update.";
    return;
  }

  statusEl.textContent = "Saving settings...";
  try {
    const response = await fetch("/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok) {
      statusEl.textContent = data.error ?? "Failed to update settings.";
      return;
    }
    if (data.restartRequired) {
      statusEl.textContent = "Settings saved. Restart required to apply database URL.";
    } else {
      statusEl.textContent = "Settings saved. Applying on next poll.";
    }
  } catch (error) {
    statusEl.textContent = `Save failed: ${error.message}`;
  }
}

async function decodeTx(hash) {
  const [logs, receipt] = await Promise.all([
    api(`/tx/${hash}`),
    api(`/tx/${hash}/receipt`).catch(() => null),
  ]);

  const grouped = logs.reduce((acc, log) => {
    acc[log.contract_name] = acc[log.contract_name] || [];
    acc[log.contract_name].push(log);
    return acc;
  }, {});

  let output = "";
  if (receipt) {
    const status = receipt.status === "0x1" ? "Success" : "Failed";
    output += `Status: ${status}\nBlock: ${receipt.blockNumber ?? "—"}\nGas used: ${receipt.gasUsed ?? "—"}\n\n`;
  }

  Object.entries(grouped).forEach(([contractName, events]) => {
    output += `${contractName}\n`;
    events.forEach((event) => {
      output += `  ${event.event_name}: ${pickKeyArgs(event.args_jsonb)}\n`;
    });
    output += "\n";
  });

  el("tx-output").textContent = output || "No decoded logs found.";
}

function bindForms() {
  el("add-contract-form").addEventListener("submit", (event) => {
    event.preventDefault();
    addContract().then(refresh);
  });

  el("events-form").addEventListener("submit", (event) => {
    event.preventDefault();
    loadEvents();
  });

  el("settings-form").addEventListener("submit", (event) => {
    event.preventDefault();
    saveSettings().then(loadSettings).then(refresh);
  });

  el("tx-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const hash = el("tx-hash").value.trim();
    if (!hash) return;
    decodeTx(hash);
  });

  el("modal-close").addEventListener("click", hideEventModal);
  el("event-modal").addEventListener("click", (event) => {
    if (event.target.id === "event-modal") {
      hideEventModal();
    }
  });

  document.querySelectorAll(".playground-buttons button").forEach((button) => {
    button.addEventListener("click", async () => {
      const endpoint = button.dataset.endpoint;
      const output = el("playground-output");
      output.textContent = "Loading...";
      try {
        const data = await api(endpoint);
        output.textContent = JSON.stringify(data, null, 2);
      } catch (error) {
        output.textContent = `Error: ${error.message}`;
      }
    });
  });
}

async function refresh() {
  await Promise.all([loadStatus(), loadContracts(), loadMetrics(), loadLogs()]);
}

bindForms();
refresh();
loadSettings();
setInterval(refresh, 15000);

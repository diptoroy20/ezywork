/*
  Dipto's Workspace - WebRTC file transfer
  Add the NEW credential-specific Metered API key below before publishing.
  This is NOT the account Secret Key. Metered documents this scoped API key
  as safe for browser use; never place your account Secret Key here.
*/
const METERED_APP = "dipto-ezywork";

const METERED_CREDENTIAL_API_KEY = "1cad699d7c5ec75b3efe9203951c5e07fda7";

const PEER_PREFIX = "dipto-workspace-";

const CHUNK_SIZE = 32 * 1024;

const fileInput = document.getElementById("fileInput");
const folderInput = document.getElementById("folderInput");
const createCodeBtn = document.getElementById("createCodeBtn");
const senderPanel = document.getElementById("senderPanel");
const connectionCode = document.getElementById("connectionCode");
const senderStatus = document.getElementById("senderStatus");
const codeInput = document.getElementById("codeInput");
const connectBtn = document.getElementById("connectBtn");
const receiverStatus = document.getElementById("receiverStatus");
const downloadList = document.getElementById("downloadList");
const progressBar = document.getElementById("progressBar");
const transferPercent = document.getElementById("transferPercent");
const transferStatus = document.getElementById("transferStatus");
const dropZone = document.getElementById("dropZone");
const fileList = document.getElementById("fileList");

let peer = null;
let room = null;          // the open connection between the two devices
let selectedFiles = [];
let sending = false;
let receiving = false;
let partial = null;       // kept after a disconnect so it can resume
let doneId = null;
let queue = [];           // selections waiting for their turn
let pending = null;       // package not yet confirmed by the other device
const sendArea = document.getElementById("sendArea");
const sendBtn = document.getElementById("sendBtn");
const [lobby, roomView, qrBox, myName, peerName] = ["lobby", "room", "qrBox", "myName", "peerName"].map(id => document.getElementById(id));
let receivedCount = 0;
let codeTimer = null;
let cachedIceServers = null;

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
function renderFiles() {
  fileList.replaceChildren(...selectedFiles.map((file, index) => {
    const row = document.createElement("li");
    const type = document.createElement("span");
    type.className = "file-type";
    type.textContent = file.name.includes(".") ? file.name.split(".").pop().slice(0, 4) : "file";
    const name = document.createElement("span");
    name.className = "file-name";
    name.textContent = file.webkitRelativePath || file.name;
    const size = document.createElement("small");
    size.textContent = formatSize(file.size);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${file.name}`);
    remove.addEventListener("click", () => updateSelectedFiles(selectedFiles.filter((_, i) => i !== index)));
    row.append(type, name, size, remove);
    return row;
  }));
}
function updateSelectedFiles(files) {
  selectedFiles = Array.from(files || []);
  renderFiles();
  senderStatus.textContent = selectedFiles.length
    ? `${selectedFiles.length} file(s) selected.`
    : "No files selected.";
  refreshButtons();
}
[fileInput, folderInput].forEach(input => input.addEventListener("change", () => {
  if (input.files.length) updateSelectedFiles(input.files);
  input.value = "";
}));
["dragenter", "dragover"].forEach(type => dropZone.addEventListener(type, event => {
  event.preventDefault();
  dropZone.classList.add("dragging");
}));
["dragleave", "drop"].forEach(type => dropZone.addEventListener(type, event => {
  event.preventDefault();
  if (type === "drop" || !dropZone.contains(event.relatedTarget)) dropZone.classList.remove("dragging");
}));
dropZone.addEventListener("drop", event => {
  const hasFolder = Array.from(event.dataTransfer.items || [])
    .some(item => item.webkitGetAsEntry?.()?.isDirectory);
  if (hasFolder) {
    alert("To send a folder, use the Choose a folder button.");
    return;
  }
  if (event.dataTransfer.files.length) updateSelectedFiles(event.dataTransfer.files);
});
// A file dropped outside the box should not replace the page.
["dragover", "drop"].forEach(type => window.addEventListener(type, event => event.preventDefault()));
async function getIceServers() {
  if (cachedIceServers) return cachedIceServers;
  if (!METERED_CREDENTIAL_API_KEY || METERED_CREDENTIAL_API_KEY === "PASTE_NEW_CREDENTIAL_API_KEY_HERE") {
    throw new Error("Add your new Metered credential API key in script.js before using file transfer.");
  }
  const url = `https://${METERED_APP}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(METERED_CREDENTIAL_API_KEY)}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    if (response.status === 401) throw new Error("Metered rejected the credential API key. Check that you copied the new credential's Show API Key value.");
    throw new Error(`Could not load TURN servers (HTTP ${response.status}).`);
  }
  const servers = await response.json();
  if (!Array.isArray(servers) || !servers.some(item => String(item.urls || "").startsWith("turn"))) {
    throw new Error("Metered did not return a valid TURN server list.");
  }
  cachedIceServers = servers;
  return servers;
}
codeInput.addEventListener("input", () => {
  codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 4);
});

function setProgress(percent, message) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  progressBar.style.width = `${value}%`;
  transferPercent.textContent = `${value}%`;
  transferStatus.textContent = message;
}
function refreshButtons() {
  lobby.hidden = Boolean(room);
  roomView.hidden = !room;
  createCodeBtn.disabled = false;
  sendArea.hidden = !room;
  const busy = sending || receiving;
  sendBtn.textContent = selectedFiles.length ? (busy ? "Add to queue" : "Send files") : (pending && !sending ? "Resume transfer" : "Send files");
  sendBtn.disabled = !(selectedFiles.length || (!busy && (pending || queue.length)));
  document.getElementById("queueStatus").textContent = queue.length ? `${queue.length} waiting in queue` : "";
  connectBtn.disabled = Boolean(room);
}
function newPeer(id, iceServers) {
  return new Peer(id, { config: { iceServers, iceTransportPolicy: "all", iceCandidatePoolSize: 4 }, debug: 1 });
}
function resetPeer() {
  clearTimeout(codeTimer);
  const oldPeer = peer;
  peer = null;
  room = null;
  sending = false;
  receiving = false;
  senderPanel.hidden = true;
  if (oldPeer && !oldPeer.destroyed) oldPeer.destroy();
  refreshButtons();
}

function joinRoom(connection, isSender) {
  connection.on("open", () => {
    if (room && room !== connection) { connection.close(); return; }
    room = connection;
    peerName.textContent = "Other device";
    room.send({ type: "hello", name: myName.value });
    clearTimeout(codeTimer);
    senderPanel.hidden = true;
    receiverStatus.textContent = "Connected. Both devices can now send files. Keep this page open.";
    senderStatus.textContent = pending
      ? "Connected again. Press Resume transfer."
      : "Connected. Choose files and press Send files.";
    refreshButtons();
  });
  connection.on("data", data => { if (room === connection) handleIncomingData(data); });
  const leave = () => {
    if (room !== connection) return;
    const interrupted = sending || receiving;
    resetPeer();
    if (interrupted) transferStatus.textContent = "Transfer interrupted. Reconnect to resume it.";
    receiverStatus.textContent = senderStatus.textContent = "The other device disconnected. Create or enter a new code.";
  };
  connection.on("close", leave);
  connection.on("error", leave);
}

sendBtn.addEventListener("click", () => {
  if (selectedFiles.length) {
    queue.push(selectedFiles);
    updateSelectedFiles([]);
  }
  sendSelectedFiles();
});

createCodeBtn.addEventListener("click", async () => {
  if (!window.Peer || !window.JSZip) {
    senderStatus.textContent = "A required library did not load. Refresh the page and try again.";
    return;
  }
  resetPeer();
  createCodeBtn.disabled = true;
  senderStatus.textContent = "Loading secure connection settings…";
  try {
    const iceServers = await getIceServers();
    let attempts = 0;
    const tryOpen = () => {
      if (attempts++ >= 12) {
        resetPeer();
        senderStatus.textContent = "Could not create a unique code. Please try again.";
        return;
      }
      const code = String(Math.floor(1000 + Math.random() * 9000));
      const current = newPeer(`${PEER_PREFIX}${code}`, iceServers);
      peer = current;
      current.on("open", () => {
        connectionCode.textContent = code;
        qrBox.replaceChildren();
        if (window.QRCode) new QRCode(qrBox, { text: `${location.href.split("#")[0]}#join=${code}`, width: 180, height: 180 });
        senderPanel.hidden = false;
        senderStatus.textContent = "Waiting for the other device…";
        refreshButtons();
        clearTimeout(codeTimer);
        codeTimer = setTimeout(() => {
          if (room) return;
          resetPeer();
          senderStatus.textContent = "Code expired. Generate a new one.";
        }, 10 * 60 * 1000);
      });
      current.on("connection", connection => {
        if (peer !== current || room) { connection.on("open", () => connection.close()); return; }
        joinRoom(connection, true);
      });
      current.on("error", error => {
        if (peer !== current || room) return;
        if (error.type === "unavailable-id") { current.destroy(); tryOpen(); return; }
        resetPeer();
        senderStatus.textContent = `Connection service error: ${error.message || error.type}`;
      });
    };
    tryOpen();
  } catch (error) {
    resetPeer();
    senderStatus.textContent = error.message || "Could not prepare TURN connection.";
  }
});

connectBtn.addEventListener("click", async () => {
  const code = codeInput.value.trim();
  if (!/^\d{4}$/.test(code)) { receiverStatus.textContent = "Please enter a valid 4-digit code."; return; }
  if (!window.Peer || !window.JSZip) { receiverStatus.textContent = "A required library did not load. Refresh the page and try again."; return; }
  resetPeer();
  connectBtn.disabled = true;
  receiverStatus.textContent = "Connecting…";
  const fail = message => { resetPeer(); receiverStatus.textContent = message; };
  try {
    const iceServers = await getIceServers();
    const current = newPeer(undefined, iceServers);
    peer = current;
    current.on("open", () => {
      if (peer !== current || room) return;
      joinRoom(current.connect(`${PEER_PREFIX}${code}`, { reliable: true, serialization: "binary" }), false);
    });
    current.on("error", error => {
      if (peer !== current || room) return;
      fail(error.type === "peer-unavailable"
        ? "Could not find that code. Make sure the sender is waiting."
        : `Connection service error: ${error.message || error.type}`);
    });
    codeTimer = setTimeout(() => { if (!room) fail("Connection timed out. Please try again."); }, 30000);
  } catch (error) {
    fail(error.message || "Could not prepare TURN connection.");
  }
});

async function sendSelectedFiles() {
  const connection = room;
  if (!connection || sending || receiving) return;
  if (!pending && !queue.length) return;
  sending = true;
  refreshButtons();
  try {
    if (!pending) {
      const files = queue[0];
      const single = files.length === 1 && !files[0].webkitRelativePath;
      let data = files[0];
      if (!single) {
        const zip = new JSZip();
        files.forEach(file => zip.file(file.webkitRelativePath || file.name, file));
        data = await zip.generateAsync(
          { type: "blob", compression: "DEFLATE", compressionOptions: { level: 3 } },
          metadata => setProgress(metadata.percent * 0.15, `Preparing ZIP: ${Math.round(metadata.percent)}%`)
        );
      }
      pending = {
        id: `${Date.now()}-${Math.random()}`,
        name: single ? data.name : `Shared_Files_${Date.now()}.zip`,
        buffer: await data.arrayBuffer()
      };
      queue.shift();
      refreshButtons();
    }
    if (room !== connection) { refreshButtons(); return; }
    senderStatus.textContent = "Sending files…";
    // The other device answers with the number of bytes it already has.
    connection.send({ type: "file-meta", id: pending.id, name: pending.name, size: pending.buffer.byteLength });
  } catch (error) {
    if (!pending) queue.shift(); // unreadable selection: do not block the queue
    sendFailed(error);
  }
}
function sendFailed(error) {
  sending = false;
  senderStatus.textContent = `Could not send files: ${error.message}. Press the button to retry.`;
  if (room) room.send({ type: "file-failed" });
  refreshButtons();
}
async function sendFrom(offset) {
  const connection = room;
  const { buffer } = pending;
  try {
    for (let start = offset; start < buffer.byteLength; start += CHUNK_SIZE) {
      while (room === connection && connection.dataChannel && connection.dataChannel.bufferedAmount > 256 * 1024) {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      if (room !== connection) return;
      connection.send(buffer.slice(start, start + CHUNK_SIZE));
      setProgress(Math.min(99, ((start + CHUNK_SIZE) / buffer.byteLength) * 100), "Sending files…");
    }
    connection.send({ type: "file-done" });
  } catch (error) {
    if (room === connection) sendFailed(error);
  }
}

function handleIncomingData(data) {
  const type = data && data.type;
  if (type === "hello") {
    peerName.textContent = String(data.name || "Other device").slice(0, 24);
  } else if (type === "file-meta") {
    if (data.id === doneId) { room.send({ type: "received" }); return; }
    if (!partial || partial.id !== data.id) partial = { id: data.id, name: data.name, size: data.size, received: 0, parts: [] };
    receiving = true;
    setProgress((partial.received / partial.size) * 100, partial.received ? "Resuming…" : "Receiving files…");
    room.send({ type: "resume", offset: partial.received });
    refreshButtons();
  } else if (type === "resume" && sending && pending) {
    sendFrom(data.offset);
  } else if (type === "file-done" && receiving) {
    const blob = new Blob(partial.parts, { type: "application/octet-stream" });
    const complete = blob.size === partial.size;
    if (complete) {
      doneId = partial.id;
      addDownload(blob, partial.name);
      setProgress(100, "Files received. Ready for the next transfer.");
    } else {
      setProgress(0, "Transfer incomplete. Ask the sender to try again.");
    }
    partial = null;
    receiving = false;
    room.send({ type: complete ? "received" : "rejected" });
    refreshButtons();
    if (!pending) sendSelectedFiles();
  } else if (type === "file-failed") {
    receiving = false;
    transferStatus.textContent = "The transfer stopped. The sender can resume it.";
    refreshButtons();
  } else if (type === "received" || type === "rejected") {
    sending = false;
    if (type === "received") {
      addEntry(`Sent to ${peerName.textContent}: ${pending.name}`);
      pending = null;
      senderStatus.textContent = "Sent.";
      setProgress(100, "Transfer completed. Ready for the next one.");
      refreshButtons();
      sendSelectedFiles();
    } else {
      senderStatus.textContent = "The files did not arrive completely. Press Resume transfer to retry.";
      refreshButtons();
    }
  } else if (receiving && (data instanceof ArrayBuffer || data instanceof Uint8Array)) {
    partial.parts.push(data);
    partial.received += data.byteLength;
    setProgress((partial.received / partial.size) * 100, "Receiving files…");
  }
}

function addEntry(content) {
  const item = document.createElement("li");
  item.append(content);
  downloadList.prepend(item);
}
function addDownload(blob, name) {
  const link = document.createElement("a");
  link.className = "download-button";
  link.href = URL.createObjectURL(blob);
  link.download = name || "shared-file";
  link.textContent = `Download ${link.download} (${formatSize(blob.size)}) from ${peerName.textContent}`;
  addEntry(link);
  link.scrollIntoView({ behavior: "smooth", block: "center" });
}

function defaultName() {
  const agent = navigator.userAgent;
  if (/iPhone|iPad/.test(agent)) return "Apple device";
  if (/Android/.test(agent)) return "Android phone";
  return /Windows/.test(agent) ? "Windows PC" : "My device";
}
try { myName.value = localStorage.getItem("deviceName") || defaultName(); }
catch { myName.value = defaultName(); }
myName.addEventListener("change", () => {
  myName.value = myName.value.trim() || defaultName();
  try { localStorage.setItem("deviceName", myName.value); } catch {}
  if (room) room.send({ type: "hello", name: myName.value });
});

refreshButtons();
// Opened from the QR code: join straight away.
const joinCode = /^#join=(\d{4})$/.exec(location.hash);
if (joinCode) {
  history.replaceState(null, "", location.pathname);
  codeInput.value = joinCode[1];
  window.addEventListener("load", () => connectBtn.click());
}

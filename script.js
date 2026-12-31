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
let incoming = null;      // the package being received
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
  createCodeBtn.textContent = room ? "Send files" : "Generate 4-digit code";
  createCodeBtn.disabled = sending || Boolean(incoming);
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
  incoming = null;
  senderPanel.hidden = true;
  if (oldPeer && !oldPeer.destroyed) oldPeer.destroy();
  refreshButtons();
}

function joinRoom(connection, isSender) {
  connection.on("open", () => {
    if (room && room !== connection) { connection.close(); return; }
    room = connection;
    clearTimeout(codeTimer);
    senderPanel.hidden = true;
    receiverStatus.textContent = "Connected. Both devices can now send files. Keep this page open.";
    senderStatus.textContent = "Connected. Choose files and press Send files.";
    refreshButtons();
    if (isSender && selectedFiles.length) sendSelectedFiles();
  });
  connection.on("data", data => { if (room === connection) handleIncomingData(data); });
  const leave = () => {
    if (room !== connection) return;
    const interrupted = sending || incoming;
    resetPeer();
    if (interrupted) setProgress(0, "Transfer interrupted.");
    receiverStatus.textContent = senderStatus.textContent = "The other device disconnected. Create or enter a new code.";
  };
  connection.on("close", leave);
  connection.on("error", leave);
}

createCodeBtn.addEventListener("click", async () => {
  if (room) { sendSelectedFiles(); return; }
  if (!window.Peer || !window.JSZip) {
    senderStatus.textContent = "A required library did not load. Refresh the page and try again.";
    return;
  }
  if (!selectedFiles.length) {
    senderStatus.textContent = "Please choose at least one file or folder first.";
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
  if (!connection || sending || incoming) return;
  if (!selectedFiles.length) { senderStatus.textContent = "Choose files first."; return; }
  const files = selectedFiles;
  sending = true;
  refreshButtons();
  try {
    const zip = new JSZip();
    files.forEach(file => zip.file(file.webkitRelativePath || file.name, file));
    const zipBlob = await zip.generateAsync(
      { type: "blob", compression: "DEFLATE", compressionOptions: { level: 3 } },
      metadata => setProgress(metadata.percent * 0.15, `Preparing ZIP: ${Math.round(metadata.percent)}%`)
    );
    const buffer = await zipBlob.arrayBuffer();
    if (room !== connection) return;
    connection.send({ type: "file-meta", size: buffer.byteLength });
    senderStatus.textContent = "Sending files…";
    for (let start = 0; start < buffer.byteLength; start += CHUNK_SIZE) {
      while (room === connection && connection.dataChannel && connection.dataChannel.bufferedAmount > 256 * 1024) {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      if (room !== connection) return;
      connection.send(buffer.slice(start, start + CHUNK_SIZE));
      const done = Math.min(1, (start + CHUNK_SIZE) / buffer.byteLength);
      setProgress(15 + done * 84, "Sending files…");
    }
    connection.send({ type: "file-done" });
  } catch (error) {
    sending = false;
    if (room === connection) connection.send({ type: "file-failed" });
    senderStatus.textContent = `Could not send files: ${error.message}`;
    setProgress(0, "Transfer failed.");
    refreshButtons();
  }
}

function handleIncomingData(data) {
  if (data && data.type === "file-meta") {
    incoming = { size: data.size, received: 0, parts: [] };
    setProgress(0, "Receiving files…");
    refreshButtons();
  } else if (data && data.type === "file-done" && incoming) {
    const blob = new Blob(incoming.parts, { type: "application/zip" });
    const complete = blob.size === incoming.size;
    incoming = null;
    if (complete) {
      addDownload(blob);
      setProgress(100, "Files received. Ready for the next transfer.");
    } else {
      setProgress(0, "Transfer incomplete. Ask the sender to try again.");
    }
    room.send({ type: complete ? "received" : "rejected" });
    refreshButtons();
  } else if (data && data.type === "file-failed") {
    incoming = null;
    setProgress(0, "The other device could not send the files.");
    refreshButtons();
  } else if (data && (data.type === "received" || data.type === "rejected")) {
    sending = false;
    if (data.type === "received") {
      updateSelectedFiles([]);
      senderStatus.textContent = "Sent. Choose more files to send again.";
      setProgress(100, "Transfer completed. Ready for the next one.");
    } else {
      senderStatus.textContent = "The files did not arrive completely. Press Send files to retry.";
      setProgress(0, "Transfer failed.");
    }
    refreshButtons();
  } else if (incoming && (data instanceof ArrayBuffer || data instanceof Uint8Array)) {
    incoming.parts.push(data);
    incoming.received += data.byteLength;
    setProgress((incoming.received / incoming.size) * 100, "Receiving files…");
  }
}

function addDownload(blob) {
  receivedCount += 1;
  const link = document.createElement("a");
  link.className = "download-button";
  link.href = URL.createObjectURL(blob);
  link.download = `Dipto_Workspace_Files_${receivedCount}.zip`;
  link.textContent = `Download ZIP ${receivedCount} (${formatSize(blob.size)})`;
  const item = document.createElement("li");
  item.append(link);
  downloadList.prepend(item);
  link.scrollIntoView({ behavior: "smooth", block: "center" });
}

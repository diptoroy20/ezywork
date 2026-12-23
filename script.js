/*
  Dipto's Workspace - WebRTC file transfer
  Add the NEW credential-specific Metered API key below before publishing.
  This is NOT the account Secret Key. Metered documents this scoped API key
  as safe for browser use; never place your account Secret Key here.
*/
const METERED_APP = "dipto-ezywork";
const METERED_CREDENTIAL_API_KEY = var myPeerConnection = new RTCPeerConnection({
  iceServers: [
    {
      urls: "stun:stun.relay.metered.ca:80",
    },
    {
      urls: "turn:global.relay.metered.ca:80",
      username: "017be68a41699f39d34e6178",
      credential: "Fcop2G62PmnZa11v",
    },
    {
      urls: "turn:global.relay.metered.ca:80?transport=tcp",
      username: "017be68a41699f39d34e6178",
      credential: "Fcop2G62PmnZa11v",
    },
    {
      urls: "turn:global.relay.metered.ca:443",
      username: "017be68a41699f39d34e6178",
      credential: "Fcop2G62PmnZa11v",
    },
    {
      urls: "turns:global.relay.metered.ca:443?transport=tcp",
      username: "017be68a41699f39d34e6178",
      credential: "Fcop2G62PmnZa11v",
    },
  ],
});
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
const downloadLink = document.getElementById("downloadLink");
const progressBar = document.getElementById("progressBar");
const transferPercent = document.getElementById("transferPercent");
const transferStatus = document.getElementById("transferStatus");

let senderPeer = null;
let receiverPeer = null;
let senderConnection = null;
let selectedFiles = [];
let receivedParts = [];
let expectedSize = 0;
let receivedSize = 0;
let receivedFileName = "Dipto_Workspace_Shared_Files.zip";
let transferBusy = false;
let cachedIceServers = null;

function updateSelectedFiles(files) {
  selectedFiles = Array.from(files || []);
  senderStatus.textContent = selectedFiles.length
    ? `${selectedFiles.length} file(s) selected. Generate a code when ready.`
    : "No files selected.";
  senderPanel.hidden = !senderPeer;
}
fileInput.addEventListener("change", () => {
  folderInput.value = "";
  updateSelectedFiles(fileInput.files);
});
folderInput.addEventListener("change", () => {
  fileInput.value = "";
  updateSelectedFiles(folderInput.files);
});
codeInput.addEventListener("input", () => {
  codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
});

function setProgress(percent, message) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  progressBar.style.width = `${value}%`;
  transferPercent.textContent = `${value}%`;
  transferStatus.textContent = message;
}
function makeCode() { return String(Math.floor(100000 + Math.random() * 900000)); }
function closePeer(peer) { if (peer && !peer.destroyed) peer.destroy(); }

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
async function createConfiguredPeer(id) {
  const iceServers = await getIceServers();
  return new Peer(id, {
    config: {
      iceServers,
      iceTransportPolicy: "all",
      iceCandidatePoolSize: 4
    },
    debug: 1
  });
}

createCodeBtn.addEventListener("click", async () => {
  if (!window.Peer || !window.JSZip) {
    senderPanel.hidden = false;
    senderStatus.textContent = "A required library did not load. Refresh the page and try again.";
    return;
  }
  if (!selectedFiles.length) {
    senderPanel.hidden = false;
    senderStatus.textContent = "Please choose at least one file or folder first.";
    return;
  }
  closePeer(senderPeer);
  senderPeer = null;
  senderConnection = null;
  senderPanel.hidden = false;
  createCodeBtn.disabled = true;
  connectionCode.textContent = "------";
  senderStatus.textContent = "Loading secure connection settings…";
  try {
    const iceServers = await getIceServers();
    let attempts = 0;
    const tryOpen = () => {
      if (attempts++ >= 12) {
        createCodeBtn.disabled = false;
        senderStatus.textContent = "Could not create a unique code. Please try again.";
        return;
      }
      const code = makeCode();
      const peer = new Peer(`${PEER_PREFIX}${code}`, {
        config: { iceServers, iceTransportPolicy: "all", iceCandidatePoolSize: 4 },
        debug: 1
      });
      senderPeer = peer;
      peer.on("open", () => {
        connectionCode.textContent = code;
        senderStatus.textContent = "Waiting for the receiving device to connect… Keep this page open.";
        createCodeBtn.disabled = false;
      });
      peer.on("connection", connection => {
        if (senderConnection) { connection.close(); return; }
        senderConnection = connection;
        senderStatus.textContent = "Device connected. Preparing your files…";
        connection.on("open", () => sendSelectedFiles(connection));
        connection.on("close", () => {
          if (transferBusy) {
            senderStatus.textContent = "Connection closed before the transfer completed.";
            setProgress(0, "Transfer interrupted.");
            transferBusy = false;
          }
        });
        connection.on("error", error => {
          senderStatus.textContent = `Connection error: ${error.message || "Please retry."}`;
        });
      });
      peer.on("error", error => {
        if (error.type === "unavailable-id") {
          closePeer(peer);
          if (senderPeer === peer) senderPeer = null;
          tryOpen();
        } else {
          createCodeBtn.disabled = false;
          senderStatus.textContent = `Connection service error: ${error.message || error.type}`;
        }
      });
    };
    tryOpen();
  } catch (error) {
    createCodeBtn.disabled = false;
    senderStatus.textContent = error.message || "Could not prepare TURN connection.";
  }
});

async function sendSelectedFiles(connection) {
  if (transferBusy) return;
  transferBusy = true;
  try {
    const zip = new JSZip();
    selectedFiles.forEach(file => zip.file(file.webkitRelativePath || file.name, file));
    senderStatus.textContent = "Compressing selected files…";
    const zipBlob = await zip.generateAsync(
      { type: "blob", compression: "DEFLATE", compressionOptions: { level: 3 } },
      metadata => setProgress(metadata.percent * 0.15, `Preparing ZIP: ${Math.round(metadata.percent)}%`)
    );
    const buffer = await zipBlob.arrayBuffer();
    const totalChunks = Math.ceil(buffer.byteLength / CHUNK_SIZE);
    connection.send({ type: "file-meta", name: "Dipto_Workspace_Shared_Files.zip", size: buffer.byteLength, totalChunks });
    senderStatus.textContent = "Sending files…";
    for (let index = 0; index < totalChunks; index++) {
      while (connection.dataChannel && connection.dataChannel.bufferedAmount > 256 * 1024) {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      const start = index * CHUNK_SIZE;
      connection.send(buffer.slice(start, Math.min(start + CHUNK_SIZE, buffer.byteLength)));
      setProgress(15 + ((index + 1) / totalChunks) * 85, `Sending ZIP package: ${Math.round(((index + 1) / totalChunks) * 100)}%`);
    }
    connection.send({ type: "file-done" });
    senderStatus.textContent = "Transfer sent. The receiving device can download the ZIP.";
    setProgress(100, "Transfer completed.");
  } catch (error) {
    senderStatus.textContent = `Could not send files: ${error.message}`;
    setProgress(0, "Transfer failed.");
  } finally { transferBusy = false; }
}

connectBtn.addEventListener("click", async () => {
  const code = codeInput.value.trim();
  if (!/^\d{6}$/.test(code)) {
    receiverStatus.textContent = "Please enter a valid 6-digit code.";
    return;
  }
  if (!window.Peer) {
    receiverStatus.textContent = "Connection library did not load. Refresh the page and try again.";
    return;
  }
  closePeer(receiverPeer);
  receiverPeer = null;
  connectBtn.disabled = true;
  downloadLink.hidden = true;
  receivedParts = [];
  receivedSize = 0;
  expectedSize = 0;
  receiverStatus.textContent = "Loading secure connection settings…";
  setProgress(0, "Preparing connection…");
  try {
    const iceServers = await getIceServers();
    receiverPeer = new Peer(undefined, {
      config: { iceServers, iceTransportPolicy: "all", iceCandidatePoolSize: 4 },
      debug: 1
    });
    const peer = receiverPeer;
    peer.on("open", () => {
      receiverStatus.textContent = "Connecting to the sending device…";
      const connection = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true, serialization: "binary" });
      const timeout = setTimeout(() => {
        if (!connection.open) {
          receiverStatus.textContent = "Connection timed out. Check that the sender page is still open and try again.";
          connectBtn.disabled = false;
          connection.close();
        }
      }, 30000);
      connection.on("open", () => {
        clearTimeout(timeout);
        receiverStatus.textContent = "Connected. Waiting for files…";
      });
      connection.on("data", handleIncomingData);
      connection.on("close", () => {
        clearTimeout(timeout);
        if (downloadLink.hidden) {
          receiverStatus.textContent = "The connection closed before the download was ready. Please try again.";
          connectBtn.disabled = false;
        }
      });
      connection.on("error", error => {
        clearTimeout(timeout);
        receiverStatus.textContent = `Connection error: ${error.message || "Please check the code."}`;
        connectBtn.disabled = false;
      });
    });
    peer.on("error", error => {
      receiverStatus.textContent = error.type === "peer-unavailable"
        ? "Could not find that code. Check the code and make sure the sender is waiting."
        : `Connection service error: ${error.message || error.type}`;
      connectBtn.disabled = false;
    });
  } catch (error) {
    receiverStatus.textContent = error.message || "Could not prepare TURN connection.";
    connectBtn.disabled = false;
  }
});

function handleIncomingData(data) {
  if (data && typeof data === "object" && !(data instanceof ArrayBuffer) && !(data instanceof Uint8Array) && !(data instanceof Blob)) {
    if (data.type === "file-meta") {
      expectedSize = Number(data.size) || 0;
      receivedFileName = data.name || "Dipto_Workspace_Shared_Files.zip";
      receivedParts = [];
      receivedSize = 0;
      receiverStatus.textContent = "Receiving files…";
      setProgress(0, "Receiving ZIP package…");
      return;
    }
    if (data.type === "file-done") {
      const blob = new Blob(receivedParts, { type: "application/zip" });
      if (expectedSize && blob.size !== expectedSize) {
        receiverStatus.textContent = "Transfer appears incomplete. Please ask the sender to retry.";
        connectBtn.disabled = false;
        return;
      }
      if (downloadLink.href) URL.revokeObjectURL(downloadLink.href);
      downloadLink.href = URL.createObjectURL(blob);
      downloadLink.download = receivedFileName;
      downloadLink.hidden = false;
      receiverStatus.textContent = "Files received successfully. Click the download button.";
      setProgress(100, "Transfer completed.");
      connectBtn.disabled = false;
      closePeer(receiverPeer);
      return;
    }
  }
  let part;
  if (data instanceof ArrayBuffer) part = data;
  else if (data instanceof Uint8Array) part = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  else if (data instanceof Blob) part = data;
  else return;
  receivedParts.push(part);
  receivedSize += part.byteLength ?? part.size ?? 0;
  setProgress(expectedSize ? (receivedSize / expectedSize) * 100 : 0, `Receiving ZIP package: ${expectedSize ? Math.round((receivedSize / expectedSize) * 100) : 0}%`);
}

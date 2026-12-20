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
let activeConnection = null;
let selectedFiles = [];
let receivedParts = [];
let expectedSize = 0;
let receivedSize = 0;
let receivedFileName = "Dipto_Workspace_Shared_Files.zip";
let transferBusy = false;

function updateSelectedFiles() {
  // Use the latest non-empty picker selection. No file-type filtering is applied.
  const fileSelection = Array.from(fileInput.files || []);
  const folderSelection = Array.from(folderInput.files || []);
  selectedFiles = folderSelection.length ? folderSelection : fileSelection;

  senderStatus.textContent = selectedFiles.length
    ? `${selectedFiles.length} item(s) selected. Generate a code when ready.`
    : "No files selected.";
  senderPanel.hidden = !senderPeer;
}

fileInput.addEventListener("change", () => {
  // Clear the other picker so the selected source is unambiguous.
  if (fileInput.files.length) folderInput.value = "";
  updateSelectedFiles();
});

folderInput.addEventListener("change", () => {
  if (folderInput.files.length) fileInput.value = "";
  updateSelectedFiles();
});

codeInput.addEventListener("input", () => {
  codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
});

function setProgress(percent, message) {
  const safePercent = Math.max(0, Math.min(100, Math.round(percent)));
  progressBar.style.width = `${safePercent}%`;
  transferPercent.textContent = `${safePercent}%`;
  transferStatus.textContent = message;
}

function makeCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function closePeer(peer) {
  if (peer && !peer.destroyed) peer.destroy();
}

function resetSender() {
  closePeer(senderPeer);
  senderPeer = null;
  activeConnection = null;
  senderPanel.hidden = true;
  connectionCode.textContent = "------";
}

createCodeBtn.addEventListener("click", async () => {
  if (!window.Peer || !window.JSZip) {
    senderStatus.textContent = "A required library did not load. Refresh the page and try again.";
    senderPanel.hidden = false;
    return;
  }
  if (!selectedFiles.length) {
    senderPanel.hidden = false;
    senderStatus.textContent = "Please choose at least one file or folder first.";
    return;
  }

  resetSender();
  senderPanel.hidden = false;
  createCodeBtn.disabled = true;
  senderStatus.textContent = "Creating a secure connection code…";

  // A prefix separates this app's short codes from other PeerJS IDs.
  let attempts = 0;
  const openPeer = () => {
    if (attempts++ > 12) {
      createCodeBtn.disabled = false;
      senderStatus.textContent = "Could not create a code. Please try again.";
      return;
    }
    const code = makeCode();
    const peer = new Peer(`dipto-workspace-${code}`);
    senderPeer = peer;

    peer.on("open", () => {
      connectionCode.textContent = code;
      senderStatus.textContent = "Waiting for the receiving device to connect…";
      createCodeBtn.disabled = false;
    });

    peer.on("connection", (connection) => {
      if (activeConnection) {
        connection.close();
        return;
      }
      activeConnection = connection;
      senderStatus.textContent = "Device connected. Preparing your files…";
      connection.on("open", () => sendSelectedFiles(connection));
      connection.on("close", () => {
        if (transferBusy) {
          senderStatus.textContent = "Connection closed before the transfer completed.";
          setProgress(0, "Transfer interrupted.");
          transferBusy = false;
        }
      });
      connection.on("error", (error) => {
        senderStatus.textContent = `Connection error: ${error.message || "Please retry."}`;
      });
    });

    peer.on("error", (error) => {
      if (error.type === "unavailable-id") {
        closePeer(peer);
        if (senderPeer === peer) senderPeer = null;
        openPeer();
      } else {
        createCodeBtn.disabled = false;
        senderStatus.textContent = `Connection service error: ${error.message || error.type}`;
      }
    });
  };
  openPeer();
});

async function sendSelectedFiles(connection) {
  if (transferBusy) return;
  transferBusy = true;
  try {
    const zip = new JSZip();
    selectedFiles.forEach((file) => {
      const relativePath = file.webkitRelativePath || file.name;
      zip.file(relativePath, file);
    });

    senderStatus.textContent = "Compressing selected files…";
    const zipBlob = await zip.generateAsync(
      { type: "blob", compression: "DEFLATE", compressionOptions: { level: 4 } },
      (metadata) => setProgress(metadata.percent * 0.15, `Preparing ZIP: ${Math.round(metadata.percent)}%`)
    );

    const arrayBuffer = await zipBlob.arrayBuffer();
    const chunkSize = 48 * 1024;
    const totalChunks = Math.ceil(arrayBuffer.byteLength / chunkSize);

    connection.send({
      type: "file-meta",
      name: "Dipto_Workspace_Shared_Files.zip",
      size: arrayBuffer.byteLength,
      totalChunks
    });

    senderStatus.textContent = "Sending files…";
    for (let index = 0; index < totalChunks; index++) {
      // Avoid building up a large browser data-channel buffer.
      while (connection.dataChannel && connection.dataChannel.bufferedAmount > 512 * 1024) {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      const start = index * chunkSize;
      const chunk = arrayBuffer.slice(start, Math.min(start + chunkSize, arrayBuffer.byteLength));
      connection.send(chunk);
      const percent = 15 + ((index + 1) / totalChunks) * 85;
      setProgress(percent, `Sending ZIP package: ${Math.round(percent)}%`);
    }

    connection.send({ type: "file-done" });
    senderStatus.textContent = "Transfer sent successfully. The receiving device can now download the ZIP.";
    setProgress(100, "Transfer completed.");
  } catch (error) {
    senderStatus.textContent = `Could not send files: ${error.message}`;
    setProgress(0, "Transfer failed.");
  } finally {
    transferBusy = false;
  }
}

connectBtn.addEventListener("click", () => {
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
  receiverPeer = new Peer();
  connectBtn.disabled = true;
  downloadLink.hidden = true;
  receivedParts = [];
  receivedSize = 0;
  expectedSize = 0;
  receiverStatus.textContent = "Connecting to the sending device…";
  setProgress(0, "Connecting…");

  receiverPeer.on("open", () => {
    const connection = receiverPeer.connect(`dipto-workspace-${code}`, {
      reliable: true
    });
    activeConnection = connection;

    connection.on("open", () => {
      receiverStatus.textContent = "Connected. Waiting for files…";
    });

    connection.on("data", handleIncomingData);

    connection.on("close", () => {
      if (!downloadLink.href) {
        receiverStatus.textContent = "The connection closed. Check the sender and try again.";
        connectBtn.disabled = false;
      }
    });

    connection.on("error", (error) => {
      receiverStatus.textContent = `Connection error: ${error.message || "Please check the code."}`;
      connectBtn.disabled = false;
    });
  });

  receiverPeer.on("error", (error) => {
    receiverStatus.textContent = error.type === "peer-unavailable"
      ? "Could not find that code. Check the code and make sure the sender is waiting."
      : `Connection service error: ${error.message || error.type}`;
    connectBtn.disabled = false;
  });
});

function handleIncomingData(data) {
  if (data && typeof data === "object" && !(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) {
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
      const url = URL.createObjectURL(blob);
      downloadLink.href = url;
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
  if (data instanceof ArrayBuffer) {
    part = data;
  } else if (data instanceof Uint8Array) {
    part = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  } else if (data instanceof Blob) {
    part = data;
  } else {
    return;
  }

  receivedParts.push(part);
  receivedSize += part.byteLength ?? part.size ?? 0;
  const percent = expectedSize ? (receivedSize / expectedSize) * 100 : 0;
  setProgress(percent, `Receiving ZIP package: ${Math.round(percent)}%`);
}

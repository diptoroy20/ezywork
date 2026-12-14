/* My Workspace - browser-to-browser file transfer
   Uses PeerJS for WebRTC signaling and data connections.
   File data is sent through the WebRTC data channel, not stored on GitHub.
*/
(() => {
  "use strict";

  const CHUNK_SIZE = 16 * 1024;
  const MAX_BUFFERED = 512 * 1024;
  const $ = (id) => document.getElementById(id);

  const els = {
    statusDot: $("statusDot"), statusText: $("statusText"),
    fileInput: $("fileInput"), dropZone: $("dropZone"), selectedFiles: $("selectedFiles"),
    createBtn: $("createBtn"), shareArea: $("shareArea"), shareCode: $("shareCode"),
    copyCodeBtn: $("copyCodeBtn"), sendBtn: $("sendBtn"),
    sendProgressWrap: $("sendProgressWrap"), sendProgressLabel: $("sendProgressLabel"),
    sendPercent: $("sendPercent"), sendProgressBar: $("sendProgressBar"), qrCode: $("qrCode"),
    codeInput: $("codeInput"), connectBtn: $("connectBtn"),
    scanQrBtn: $("scanQrBtn"), stopScanBtn: $("stopScanBtn"), qrReaderWrap: $("qrReaderWrap"),
    receiveProgressWrap: $("receiveProgressWrap"), receiveProgressLabel: $("receiveProgressLabel"),
    receivePercent: $("receivePercent"), receiveProgressBar: $("receiveProgressBar"),
    receivedArea: $("receivedArea"), receivedFiles: $("receivedFiles")
  };

  let peer = null;
  let connection = null;
  let selectedFiles = [];
  let incoming = null;
  let receivedCount = 0;
  let transferBusy = false;
  let qrScanner = null;

  $("year").textContent = new Date().getFullYear();

  function setStatus(message, state = "ready") {
    els.statusText.textContent = message;
    els.statusDot.className = `status-dot ${state}`;
  }

  function setProgress(kind, percent, label) {
    const sending = kind === "send";
    const wrap = sending ? els.sendProgressWrap : els.receiveProgressWrap;
    const bar = sending ? els.sendProgressBar : els.receiveProgressBar;
    const pct = sending ? els.sendPercent : els.receivePercent;
    const caption = sending ? els.sendProgressLabel : els.receiveProgressLabel;
    wrap.classList.remove("hidden");
    bar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    pct.textContent = `${Math.round(percent)}%`;
    caption.textContent = label;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "";
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let value = bytes / 1024;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index++;
    }
    return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[index]}`;
  }

  function safeName(name) {
    return String(name || "download").replace(/[\\/]/g, "_");
  }

  function renderSelectedFiles() {
    if (!selectedFiles.length) {
      els.selectedFiles.textContent = "No files selected yet.";
      els.selectedFiles.classList.add("empty-list");
      return;
    }
    els.selectedFiles.classList.remove("empty-list");
    els.selectedFiles.innerHTML = selectedFiles.map((file, index) =>
      `<div class="file-row"><span class="file-name" title="${escapeHTML(file.name)}">${escapeHTML(file.name)}</span><span>${formatBytes(file.size)}</span><button class="remove-file" data-index="${index}" aria-label="Remove ${escapeHTML(file.name)}">×</button></div>`
    ).join("");
    els.selectedFiles.querySelectorAll(".remove-file").forEach((button) => {
      button.addEventListener("click", () => {
        selectedFiles.splice(Number(button.dataset.index), 1);
        renderSelectedFiles();
      });
    });
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[char]);
  }

  function closePeer() {
    if (connection) {
      try { connection.close(); } catch (_) {}
      connection = null;
    }
    if (peer) {
      try { peer.destroy(); } catch (_) {}
      peer = null;
    }
  }

  function createPeer() {
    if (typeof Peer === "undefined") {
      throw new Error("The connection library could not load. Check your internet connection and reload this page.");
    }
    // PeerJS's public cloud broker is used only for exchanging connection details.
    // WebRTC attempts a direct encrypted peer-to-peer connection using STUN.
    return new Peer(undefined, { debug: 1 });
  }

  els.fileInput.addEventListener("change", (event) => {
    selectedFiles = Array.from(event.target.files || []);
    renderSelectedFiles();
  });

  ["dragenter", "dragover"].forEach((eventName) => {
    els.dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      els.dropZone.classList.add("drag-over");
    });
  });
  ["dragleave", "drop"].forEach((eventName) => {
    els.dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      els.dropZone.classList.remove("drag-over");
    });
  });
  els.dropZone.addEventListener("drop", (event) => {
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length) {
      selectedFiles = files;
      renderSelectedFiles();
    }
  });

  els.createBtn.addEventListener("click", async () => {
    if (!selectedFiles.length) {
      setStatus("Choose at least one file before creating a code.", "error");
      return;
    }
    closePeer();
    els.createBtn.disabled = true;
    setStatus("Creating a secure connection code…", "working");
    try {
      peer = createPeer();
      peer.on("open", (id) => {
        els.shareCode.textContent = id;
        els.qrCode.innerHTML = "";
        if (typeof QRCode !== "undefined") {
          new QRCode(els.qrCode, { text: id, width: 176, height: 176, correctLevel: QRCode.CorrectLevel.M });
        } else { els.qrCode.textContent = "QR library unavailable"; }
        els.shareArea.classList.remove("hidden");
        els.sendBtn.classList.add("hidden");
        els.sendProgressWrap.classList.add("hidden");
        els.createBtn.disabled = false;
        setStatus("Code created. Waiting for the receiving device.", "ready");
      });
      peer.on("connection", (conn) => {
        if (connection && connection.open) {
          conn.close();
          return;
        }
        connection = conn;
        prepareConnection(conn, "sender");
      });
      peer.on("error", (error) => {
        els.createBtn.disabled = false;
        setStatus(peerErrorMessage(error), "error");
      });
      peer.on("disconnected", () => setStatus("Signaling connection interrupted. Reconnecting…", "working"));
    } catch (error) {
      els.createBtn.disabled = false;
      setStatus(error.message || "Could not create a transfer code.", "error");
    }
  });

  els.copyCodeBtn.addEventListener("click", async () => {
    const code = els.shareCode.textContent.trim();
    try {
      await navigator.clipboard.writeText(code);
      els.copyCodeBtn.textContent = "Copied!";
      setTimeout(() => { els.copyCodeBtn.textContent = "Copy"; }, 1600);
    } catch (_) {
      setStatus("Copy was blocked by the browser. Select and copy the code manually.", "error");
    }
  });


  async function startQrScanner() {
    if (typeof Html5Qrcode === "undefined") {
      setStatus("QR scanner library could not load. Enter the code manually.", "error");
      return;
    }
    els.qrReaderWrap.classList.remove("hidden");
    els.scanQrBtn.disabled = true;
    try {
      qrScanner = new Html5Qrcode("qrReader");
      await qrScanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        async (decodedText) => {
          els.codeInput.value = decodedText.trim();
          await stopQrScanner();
          setStatus("QR code scanned. Connecting…", "working");
          els.connectBtn.click();
        },
        () => {}
      );
      setStatus("Camera active. Point it at the sender's QR code.", "working");
    } catch (_) {
      await stopQrScanner();
      setStatus("Could not start camera. Allow camera access or enter the code manually.", "error");
    }
  }

  async function stopQrScanner() {
    if (qrScanner) {
      try {
        if (qrScanner.isScanning) await qrScanner.stop();
        await qrScanner.clear();
      } catch (_) {}
      qrScanner = null;
    }
    els.qrReaderWrap.classList.add("hidden");
    els.scanQrBtn.disabled = false;
  }

  els.scanQrBtn.addEventListener("click", startQrScanner);
  els.stopScanBtn.addEventListener("click", stopQrScanner);

  els.connectBtn.addEventListener("click", () => {
    const code = els.codeInput.value.trim();
    if (!code) {
      setStatus("Enter the sender's transfer code.", "error");
      return;
    }
    closePeer();
    els.connectBtn.disabled = true;
    setStatus("Connecting to sender…", "working");
    try {
      peer = createPeer();
      peer.on("open", () => {
        connection = peer.connect(code, { reliable: true, serialization: "binary" });
        prepareConnection(connection, "receiver");
      });
      peer.on("error", (error) => {
        els.connectBtn.disabled = false;
        setStatus(peerErrorMessage(error), "error");
      });
    } catch (error) {
      els.connectBtn.disabled = false;
      setStatus(error.message || "Could not connect.", "error");
    }
  });

  function prepareConnection(conn, role) {
    conn.on("open", () => {
      els.connectBtn.disabled = false;
      setStatus("Devices connected. Ready to transfer.", "connected");
      if (role === "sender") {
        els.sendBtn.classList.remove("hidden");
        els.sendProgressWrap.classList.remove("hidden");
        setProgress("send", 0, "Receiver connected. Ready to send.");
      } else {
        els.receiveProgressWrap.classList.remove("hidden");
        setProgress("receive", 0, "Connected. Waiting for sender to start…");
      }
    });

    conn.on("data", (data) => {
      if (role === "receiver") handleIncomingData(data);
    });

    conn.on("close", () => {
      transferBusy = false;
      els.connectBtn.disabled = false;
      els.sendBtn.disabled = false;
      setStatus("Connection closed. Create or enter a code to connect again.", "ready");
    });

    conn.on("error", () => {
      transferBusy = false;
      els.connectBtn.disabled = false;
      els.sendBtn.disabled = false;
      setStatus("The connection encountered an error. Please reconnect and try again.", "error");
    });
  }

  els.sendBtn.addEventListener("click", async () => {
    if (!connection?.open || transferBusy || !selectedFiles.length) return;
    transferBusy = true;
    els.sendBtn.disabled = true;
    try {
      const totalBytes = selectedFiles.reduce((sum, file) => sum + file.size, 0);
      let sentBytes = 0;
      for (let fileIndex = 0; fileIndex < selectedFiles.length; fileIndex++) {
        const file = selectedFiles[fileIndex];
        connection.send({
          type: "file-start",
          name: file.name,
          size: file.size,
          mime: file.type || "application/octet-stream",
          index: fileIndex + 1,
          total: selectedFiles.length
        });

        for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
          const buffer = await file.slice(offset, Math.min(offset + CHUNK_SIZE, file.size)).arrayBuffer();
          await waitForBufferSpace(connection);
          if (!connection.open) throw new Error("The receiving device disconnected.");
          connection.send(buffer);
          sentBytes += buffer.byteLength;
          const percent = totalBytes ? (sentBytes / totalBytes) * 100 : 100;
          setProgress("send", percent, `Sending ${file.name} (${formatBytes(sentBytes)} of ${formatBytes(totalBytes)})`);
        }
        connection.send({ type: "file-end" });
      }
      setProgress("send", 100, "All files sent successfully.");
      setStatus("Transfer completed successfully.", "connected");
    } catch (error) {
      setStatus(error.message || "File transfer failed.", "error");
    } finally {
      transferBusy = false;
      els.sendBtn.disabled = false;
    }
  });

  function waitForBufferSpace(conn) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const check = () => {
        if (!conn.open) return reject(new Error("Connection closed during transfer."));
        const buffered = conn.dataChannel?.bufferedAmount || 0;
        if (buffered < MAX_BUFFERED) return resolve();
        if (Date.now() - started > 120000) return reject(new Error("Transfer timed out while waiting for the network."));
        setTimeout(check, 30);
      };
      check();
    });
  }

  function handleIncomingData(data) {
    if (data && typeof data === "object" && !(data instanceof ArrayBuffer) && !(data instanceof Blob)) {
      if (data.type === "file-start") {
        incoming = {
          name: safeName(data.name),
          size: Number(data.size) || 0,
          mime: data.mime || "application/octet-stream",
          chunks: [],
          received: 0
        };
        setProgress("receive", 0, `Receiving ${incoming.name}…`);
        return;
      }
      if (data.type === "file-end" && incoming) {
        finishIncomingFile();
        return;
      }
    }

    if (!incoming) return;
    if (data instanceof ArrayBuffer) {
      incoming.chunks.push(data);
      incoming.received += data.byteLength;
    } else if (data instanceof Blob) {
      incoming.chunks.push(data);
      incoming.received += data.size;
    } else {
      return;
    }
    const percent = incoming.size ? (incoming.received / incoming.size) * 100 : 100;
    setProgress("receive", percent, `Receiving ${incoming.name} (${formatBytes(incoming.received)} of ${formatBytes(incoming.size)})`);
  }

  function finishIncomingFile() {
    const fileData = incoming;
    incoming = null;
    const blob = new Blob(fileData.chunks, { type: fileData.mime });
    const url = URL.createObjectURL(blob);
    const row = document.createElement("div");
    row.className = "received-file";
    const details = document.createElement("div");
    details.className = "received-details";
    const name = document.createElement("strong");
    name.textContent = fileData.name;
    const size = document.createElement("span");
    size.textContent = formatBytes(blob.size);
    details.append(name, size);
    const link = document.createElement("a");
    link.className = "download-button";
    link.href = url;
    link.download = fileData.name;
    link.textContent = "Download";
    row.append(details, link);
    els.receivedFiles.appendChild(row);
    els.receivedArea.classList.remove("hidden");
    receivedCount++;
    setProgress("receive", 100, `${fileData.name} received. ${receivedCount} file(s) ready.`);
    setStatus("File received. Save it using the Download button.", "connected");
  }

  function peerErrorMessage(error) {
    const messages = {
      "peer-unavailable": "No sender was found for that code. Check the code and try again.",
      "network": "Could not reach the signaling service. Check your internet connection.",
      "server-error": "The free connection service is temporarily unavailable. Try again later.",
      "unavailable-id": "Could not create a unique code. Please try again."
    };
    return messages[error?.type] || error?.message || "Connection error. Please try again.";
  }

  window.addEventListener("beforeunload", () => { closePeer(); if (qrScanner?.isScanning) qrScanner.stop().catch(() => {}); });
})();

/* Xmas Hitster: the game runs entirely in the browser. */
"use strict";

const PREVIEW_LENGTH_MS = 30_000;
const ORIENTATION_DEBOUNCE_MS = 400;
const ITUNES_SEARCH_URL = "https://itunes.apple.com/search";

const elements = {
  startButton: document.getElementById("start-button"),
  homeView: document.getElementById("home-view"),
  homeMessage: document.getElementById("home-message"),
  gameView: document.getElementById("game-view"),
  scannerView: document.getElementById("scanner-view"),
  cameraPicker: document.getElementById("camera-picker"),
  cameraSelect: document.getElementById("camera-select"),
  cameraHelp: document.getElementById("camera-help"),
  retryScanButton: document.getElementById("retry-scan-button"),
  status: document.getElementById("status-text"),
  statusDot: document.getElementById("status-dot"),
  message: document.getElementById("game-message"),
  audio: document.getElementById("audio-player"),
  playButton: document.getElementById("play-button"),
  playIcon: document.getElementById("play-icon"),
  playLabel: document.getElementById("play-label"),
  revealButton: document.getElementById("reveal-button"),
  nextButton: document.getElementById("next-button"),
  sensorToggle: document.getElementById("sensor-toggle"),
  songCard: document.querySelector(".song-card"),
  songTitle: document.getElementById("song-title"),
  songArtist: document.getElementById("song-artist"),
  songYear: document.getElementById("song-year"),
  cardArt: document.getElementById("card-art"),
  timerProgress: document.getElementById("timer-progress"),
  timerValue: document.getElementById("timer-value"),
  timerState: document.getElementById("timer-state")
};

const state = {
  scanner: null,
  scannerRunning: false,
  scannerStarting: false,
  cameras: null,
  selectedCameraId: "",
  started: false,
  loading: false,
  song: null,
  revealed: false,
  playing: false,
  elapsedBeforePause: 0,
  playbackStartedAt: 0,
  timerInterval: null,
  playbackEndTimeout: null,
  sensorEnabled: true,
  faceDown: false,
  lastOrientation: null,
  orientationTimer: null,
  audioContext: null,
  scanGeneration: 0
};

function showMessage(text, isError) {
  elements.message.textContent = text;
  elements.message.classList.toggle("error", Boolean(isError));
  elements.homeMessage.textContent = text;
  elements.homeMessage.classList.toggle("error", Boolean(isError));
}

function setStatus(text, mode) {
  elements.status.textContent = text;
  elements.statusDot.classList.toggle("is-playing", mode === "playing");
  elements.statusDot.classList.toggle("is-paused", mode === "paused");
}

function formatTime(milliseconds) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000));
  return `00:${String(seconds).padStart(2, "0")}`;
}

function getElapsed() {
  if (!state.playing) return state.elapsedBeforePause;
  return state.elapsedBeforePause + (performance.now() - state.playbackStartedAt);
}

function updateTimer() {
  const elapsed = Math.min(getElapsed(), PREVIEW_LENGTH_MS);
  const remaining = PREVIEW_LENGTH_MS - elapsed;
  elements.timerValue.textContent = formatTime(remaining);
  elements.timerProgress.style.width = `${(elapsed / PREVIEW_LENGTH_MS) * 100}%`;
  if (state.playing && elapsed >= PREVIEW_LENGTH_MS) {
    pausePlayback("Vorschau beendet");
  }
}

function updatePlaybackControls() {
  elements.playIcon.textContent = state.playing ? "Ⅱ" : "▶";
  elements.playLabel.textContent = state.playing ? "Pause" : "Abspielen";
}

function updateSongVisibility() {
  const isHidden = Boolean(state.song && !state.revealed);
  elements.songCard.classList.toggle("is-hidden", isHidden);
  elements.revealButton.textContent = state.revealed ? "Lösung angezeigt" : "Lösung anzeigen";
  if (state.song && state.revealed) {
    elements.songTitle.textContent = state.song.title;
    elements.songArtist.textContent = state.song.artist;
    elements.songYear.textContent = state.song.year || "Erscheinungsjahr unbekannt";
    if (state.song.artworkUrl) {
      const image = document.createElement("img");
      image.src = state.song.artworkUrl;
      image.alt = "Cover des Songs";
      elements.cardArt.replaceChildren(image);
    }
  } else {
    elements.songTitle.textContent = state.song ? "Song geladen" : "Noch kein Song";
    elements.songArtist.textContent = state.song ? "Lösung aufdecken, wenn ihr bereit seid" : "Scanne einen Weihnachts-Hit";
    elements.songYear.textContent = "";
    elements.cardArt.innerHTML = '<span>✦</span><span class="art-caption">MYSTERY<br>TRACK</span>';
  }
}

function resetSong() {
  state.scanGeneration += 1;
  state.song = null;
  state.revealed = false;
  state.loading = false;
  state.elapsedBeforePause = 0;
  state.playbackStartedAt = 0;
  state.playing = false;
  window.clearInterval(state.timerInterval);
  window.clearTimeout(state.playbackEndTimeout);
  state.timerInterval = null;
  state.playbackEndTimeout = null;
  elements.audio.pause();
  elements.audio.removeAttribute("src");
  elements.audio.load();
  elements.songTitle.textContent = "Noch kein Song";
  elements.songArtist.textContent = "Scanne einen Weihnachts-Hit";
  elements.songYear.textContent = "";
  elements.cardArt.innerHTML = '<span>✦</span><span class="art-caption">MYSTERY<br>TRACK</span>';
  elements.playButton.disabled = true;
  elements.revealButton.disabled = true;
  elements.nextButton.disabled = true;
  elements.timerValue.textContent = "00:30";
  elements.timerProgress.style.width = "0%";
  elements.timerState.textContent = "WARTET AUF SONG";
  updateSongVisibility();
  updatePlaybackControls();
  setStatus("Bereit zum Scannen", "ready");
}

function normalizeSongPayload(rawText) {
  const text = rawText.trim();
  if (!text) throw new Error("Der QR-Code ist leer.");

  if (text.startsWith("{")) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("Der QR-Code enthält ungültiges JSON.");
    }
    if (!data || typeof data.artist !== "string" || typeof data.title !== "string") {
      throw new Error('JSON benötigt die Felder "artist" und "title".');
    }
    return {
      artist: data.artist.trim(),
      title: data.title.trim(),
      year: data.year ? String(data.year) : ""
    };
  }

  if (/^https?:\/\//i.test(text)) {
    let url;
    try {
      url = new URL(text);
    } catch {
      throw new Error("Die URL im QR-Code ist ungültig.");
    }
    const artist = url.searchParams.get("artist");
    const title = url.searchParams.get("title");
    if (artist && title) {
      return { artist: artist.trim(), title: title.trim(), year: url.searchParams.get("year") || "" };
    }
    const query = url.searchParams.get("q") || url.searchParams.get("term");
    if (query) return parseSearchPhrase(query);
    throw new Error("URL-QR-Codes brauchen ?artist=...&title=... oder ?q=Künstler+-+Titel.");
  }

  return parseSearchPhrase(text);
}

function parseSearchPhrase(phrase) {
  const separator = phrase.indexOf(" - ");
  if (separator <= 0 || separator >= phrase.length - 3) {
    throw new Error('Bitte "Künstler - Titel" scannen, zum Beispiel "Wham! - Last Christmas".');
  }
  return {
    artist: phrase.slice(0, separator).trim(),
    title: phrase.slice(separator + 3).trim(),
    year: ""
  };
}

async function findPreview(song, generation) {
  const term = `${song.artist} ${song.title}`;
  const url = new URL(ITUNES_SEARCH_URL);
  url.searchParams.set("term", term);
  url.searchParams.set("entity", "song");
  url.searchParams.set("limit", "1");

  let response;
  try {
    response = await fetch(url.toString());
  } catch {
    throw new Error("Keine Verbindung zu iTunes. Prüfe deine Internetverbindung und scanne die Karte erneut.");
  }
  if (!response.ok) throw new Error(`Die iTunes-Suche ist gerade nicht erreichbar (HTTP ${response.status}).`);

  const data = await response.json();
  const result = (data.results || []).find(item => item.previewUrl);
  if (!result) throw new Error("Kein abspielbarer iTunes-Song gefunden. Prüfe Künstler und Titel auf dem QR-Code.");
  if (generation !== state.scanGeneration) return null;

  return {
    title: result.trackName || song.title,
    artist: result.artistName || song.artist,
    year: song.year || (result.releaseDate ? result.releaseDate.slice(0, 4) : ""),
    previewUrl: result.previewUrl,
    artworkUrl: result.artworkUrl100 || ""
  };
}

function playFeedback() {
  try {
    if (!state.audioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (state.audioContext.state === "suspended") state.audioContext.resume();
    const oscillator = state.audioContext.createOscillator();
    const gain = state.audioContext.createGain();
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, state.audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, state.audioContext.currentTime + 0.11);
    oscillator.connect(gain);
    gain.connect(state.audioContext.destination);
    oscillator.start();
    oscillator.stop(state.audioContext.currentTime + 0.12);
  } catch {
    // Audio feedback is optional; the visual message and vibration remain available.
  }
}

async function handleScan(decodedText) {
  if (state.loading || state.song) return;
  state.loading = true;
  const generation = ++state.scanGeneration;
  if (navigator.vibrate) navigator.vibrate(100);
  playFeedback();
  showMessage("QR-Code erkannt – Song wird gesucht …", false);
  setStatus("Song wird geladen …", "ready");
  await stopScanner();

  try {
    const payload = normalizeSongPayload(decodedText);
    const result = await findPreview(payload, generation);
    if (!result || generation !== state.scanGeneration) return;
    state.song = result;
    state.loading = false;
    elements.audio.src = result.previewUrl;
    elements.playButton.disabled = false;
    elements.revealButton.disabled = false;
    elements.nextButton.disabled = false;
    elements.timerState.textContent = "BEREIT ZUM ABSPIELEN";
    updateSongVisibility();
    setStatus("Song geladen – Handy umdrehen!", "ready");
    showMessage("Song geladen. Display nach unten drehen oder manuell abspielen.", false);
    if (state.sensorEnabled && state.faceDown) {
      window.clearTimeout(state.orientationTimer);
      state.orientationTimer = window.setTimeout(() => {
        if (state.sensorEnabled && state.faceDown && state.song) startPlayback();
      }, ORIENTATION_DEBOUNCE_MS);
    }
  } catch (error) {
    if (generation !== state.scanGeneration) return;
    state.loading = false;
    setStatus("Bereit zum Scannen", "ready");
    showMessage(error.message || "Song konnte nicht geladen werden.", true);
    await startScanner();
  }
}

async function startPlayback() {
  if (!state.song || state.playing) return;
  if (getElapsed() >= PREVIEW_LENGTH_MS) {
    showMessage("Die 30-Sekunden-Vorschau ist beendet. Scanne die nächste Karte.", false);
    return;
  }
  try {
    await elements.audio.play();
    state.playing = true;
    state.playbackStartedAt = performance.now();
    state.timerInterval = window.setInterval(updateTimer, 50);
    state.playbackEndTimeout = window.setTimeout(
      () => pausePlayback("Vorschau beendet", true),
      Math.max(0, PREVIEW_LENGTH_MS - state.elapsedBeforePause)
    );
    elements.timerState.textContent = "SPIELT";
    updatePlaybackControls();
    setStatus("Spielt (Countdown 30s → 0s)", "playing");
    showMessage("Jetzt raten – Titel, Interpret und Jahr bleiben verborgen.", false);
  } catch {
    showMessage("Wiedergabe blockiert. Tippe auf „Abspielen“, um es erneut zu versuchen.", true);
  }
}

function pausePlayback(reason, forceEnd) {
  if (!state.playing) return;
  state.elapsedBeforePause = forceEnd ? PREVIEW_LENGTH_MS : Math.min(getElapsed(), PREVIEW_LENGTH_MS);
  state.playing = false;
  elements.audio.pause();
  window.clearInterval(state.timerInterval);
  window.clearTimeout(state.playbackEndTimeout);
  state.timerInterval = null;
  state.playbackEndTimeout = null;
  updateTimer();
  updatePlaybackControls();
  const ended = state.elapsedBeforePause >= PREVIEW_LENGTH_MS;
  elements.timerState.textContent = ended ? "VORSCHAU BEENDET" : "PAUSE";
  setStatus(ended ? "Vorschau beendet" : "Pause", ended ? "ready" : "paused");
  if (reason) showMessage(reason, false);
}

async function togglePlayback() {
  if (state.playing) {
    pausePlayback("Wiedergabe pausiert.");
  } else {
    await startPlayback();
  }
}

async function startScanner() {
  if (!state.started || state.scannerRunning || state.scannerStarting || state.song) return;
  state.scannerStarting = true;
  elements.scannerView.hidden = false;
  elements.retryScanButton.hidden = true;
  setStatus("Kamera wird geöffnet …", "ready");
  try {
    if (typeof Html5Qrcode === "undefined") {
      await loadScannerLibrary();
    }
    if (!state.cameras) {
      state.cameras = await discoverCameras();
      populateCameraOptions();
    }
    if (!state.scanner) state.scanner = new Html5Qrcode("reader", { verbose: false });
    const cameraConfig = state.selectedCameraId || { facingMode: "environment" };
    await state.scanner.start(
      cameraConfig,
      { fps: 10, qrbox: { width: getScanBoxSize(), height: getScanBoxSize() }, aspectRatio: 1 },
      handleScan,
      () => {}
    );
    state.scannerRunning = true;
    setStatus("Bereit zum Scannen", "ready");
    showMessage(state.selectedCameraId ? `Kamera aktiv: ${getSelectedCameraLabel()}.` : "Automatische Rückkamera aktiv. Bei mehreren Linsen kannst du oben eine Kamera auswählen.", false);
  } catch (error) {
    elements.retryScanButton.hidden = false;
    const detail = error && error.message ? ` (${error.message})` : "";
    const libraryUnavailable = typeof Html5Qrcode === "undefined";
    setStatus(libraryUnavailable ? "Scanner nicht verfügbar" : "Kamera nicht verfügbar", "paused");
    showMessage(libraryUnavailable
      ? `Der QR-Scanner konnte nicht geladen werden. Prüfe deine Internetverbindung.${detail}`
      : `Kamerazugriff fehlgeschlagen. Erlaube Chrome den Kamerazugriff und öffne die App über HTTPS oder localhost.${detail}`, true);
  } finally {
    state.scannerStarting = false;
  }
}

function getScanBoxSize() {
  return Math.floor(Math.min(260, Math.max(180, window.innerWidth - 96)));
}

async function discoverCameras() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return [];
  }

  let permissionStream;
  try {
    permissionStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } }
    });
  } finally {
    if (permissionStream) permissionStream.getTracks().forEach(track => track.stop());
  }

  if (typeof navigator.mediaDevices.enumerateDevices !== "function") {
    return [];
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cameras = devices.filter(device => device.kind === "videoinput");
  const rearCameras = cameras.filter(device => isRearCamera(device.label));
  const nonUltraWideRearCameras = rearCameras.filter(device => !isUltraWideCamera(device.label));
  const preferredCameras = (nonUltraWideRearCameras.length ? nonUltraWideRearCameras : rearCameras)
    .slice()
    .sort((first, second) => cameraPreference(second.label) - cameraPreference(first.label));
  state.selectedCameraId = preferredCameras.length ? preferredCameras[0].deviceId : "";
  return cameras;
}

function isRearCamera(label) {
  return /(back|rear|environment|rück|world)/i.test(label);
}

function isUltraWideCamera(label) {
  return /(ultra[\s-]?wide|ultrawide|0[.,]5\s*x|0[.,]5x)/i.test(label);
}

function populateCameraOptions() {
  const options = state.cameras.slice().sort((first, second) => {
    return Number(isRearCamera(second.label)) - Number(isRearCamera(first.label));
  });
  elements.cameraPicker.hidden = options.length < 2;
  elements.cameraHelp.hidden = options.length < 2;
  if (options.length < 2) return;

  const automaticOption = document.createElement("option");
  automaticOption.value = "";
  automaticOption.textContent = "Automatisch (Rückkamera)";
  elements.cameraSelect.replaceChildren(automaticOption);
  options.forEach(camera => {
    const option = document.createElement("option");
    option.value = camera.deviceId;
    const cameraIndex = state.cameras.indexOf(camera) + 1;
    option.textContent = formatCameraLabel(camera.label, cameraIndex);
    elements.cameraSelect.appendChild(option);
  });
  elements.cameraSelect.value = state.selectedCameraId;
}

function formatCameraLabel(label, index) {
  if (isUltraWideCamera(label)) return "Ultraweitwinkel";
  if (/(tele|zoom)/i.test(label)) return "Telekamera";
  if (isRearCamera(label)) {
    if (/(main|primary|standard|wide|1\s*x)/i.test(label)) return "Hauptkamera";
    const cameraNumber = label.match(/(?:camera|cam)\s*(?:2\s*)?(\d+)/i);
    return `Rückkamera ${cameraNumber ? cameraNumber[1] : index}`;
  }
  if (/front|user|front-facing/i.test(label)) return "Frontkamera";
  return label || `Kamera ${index}`;
}

function getSelectedCameraLabel() {
  const camera = state.cameras.find(item => item.deviceId === state.selectedCameraId);
  return camera ? formatCameraLabel(camera.label, state.cameras.indexOf(camera) + 1) : "Rückkamera";
}

function cameraPreference(label) {
  let score = 0;
  if (/(main|primary|standard|wide)/i.test(label) && !isUltraWideCamera(label)) score += 20;
  if (isUltraWideCamera(label)) score -= 30;
  if (/(tele|zoom)/i.test(label)) score -= 10;
  const cameraNumber = label.match(/(?:camera|cam)\s*(?:2\s*)?(\d+)/i);
  if (cameraNumber) score -= Number(cameraNumber[1]);
  return score;
}

async function changeCamera() {
  if (!state.started || state.song || state.scannerStarting) return;
  state.selectedCameraId = elements.cameraSelect.value;
  await stopScanner();
  await startScanner();
}

let scannerLibraryPromise;
function loadScannerLibrary() {
  if (typeof Html5Qrcode !== "undefined") return Promise.resolve();
  if (!scannerLibraryPromise) {
    scannerLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js";
      script.onload = () => typeof Html5Qrcode !== "undefined" ? resolve() : reject(new Error("Scanner-Bibliothek nicht verfügbar."));
      script.onerror = () => reject(new Error("Scanner-Bibliothek konnte nicht geladen werden."));
      document.head.appendChild(script);
    }).catch(error => {
      scannerLibraryPromise = null;
      throw error;
    });
  }
  return scannerLibraryPromise;
}

async function stopScanner() {
  if (!state.scanner || !state.scannerRunning) return;
  try {
    await state.scanner.stop();
    state.scannerRunning = false;
    elements.scannerView.hidden = true;
  } catch (error) {
    showMessage(`Scanner konnte nicht angehalten werden: ${error.message || "unbekannter Fehler"}`, true);
  }
}

async function enableOrientationSensor() {
  if (!("DeviceOrientationEvent" in window)) {
    state.sensorEnabled = false;
    elements.sensorToggle.checked = false;
    showMessage("Dieser Browser unterstützt keine Bewegungssensoren. Du kannst weiterhin manuell abspielen.", false);
    return;
  }
  if (typeof DeviceOrientationEvent.requestPermission === "function") {
    try {
      const permission = await DeviceOrientationEvent.requestPermission();
      if (permission !== "granted") throw new Error("Sensorfreigabe abgelehnt.");
    } catch {
      state.sensorEnabled = false;
      elements.sensorToggle.checked = false;
      showMessage("Sensorfreigabe nicht erteilt. Die Wiedergabe funktioniert weiterhin über den Play-Button.", false);
      return;
    }
  }
  state.sensorEnabled = true;
  state.lastOrientation = null;
  window.addEventListener("deviceorientation", onOrientation);
}

function onOrientation(event) {
  if (!state.sensorEnabled || event.beta === null || event.gamma === null) return;
  const faceDown = Math.abs(event.beta) >= 150;
  if (state.lastOrientation === faceDown) return;
  state.lastOrientation = faceDown;
  window.clearTimeout(state.orientationTimer);
  state.orientationTimer = window.setTimeout(() => {
    state.faceDown = faceDown;
    if (!state.song) return;
    if (faceDown) {
      startPlayback();
    } else if (state.playing) {
      pausePlayback("Display nach oben – Wiedergabe pausiert.");
    }
  }, ORIENTATION_DEBOUNCE_MS);
}

async function beginGame() {
  if (state.started) return;
  state.started = true;
  elements.startButton.disabled = true;
  elements.homeView.hidden = true;
  elements.gameView.hidden = false;
  const orientationPermission = enableOrientationSensor();
  try {
    if (window.AudioContext || window.webkitAudioContext) {
      state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
      await state.audioContext.resume();
    }
  } catch {
    showMessage("Audio konnte nicht aktiviert werden. Der Play-Button versucht es bei Bedarf erneut.", false);
  }
  await orientationPermission;
  await startScanner();
}

elements.startButton.addEventListener("click", beginGame);
elements.retryScanButton.addEventListener("click", startScanner);
elements.cameraSelect.addEventListener("change", changeCamera);
elements.playButton.addEventListener("click", togglePlayback);
elements.revealButton.addEventListener("click", () => {
  if (!state.song) return;
  state.revealed = true;
  updateSongVisibility();
  elements.revealButton.disabled = true;
  showMessage("Aufgelöst – ordnet den Song jetzt auf eurer Zeitlinie ein.", false);
});
elements.nextButton.addEventListener("click", async () => {
  await stopScanner();
  resetSong();
  state.loading = false;
  showMessage("", false);
  await startScanner();
});
elements.sensorToggle.addEventListener("change", async event => {
  state.sensorEnabled = event.target.checked;
  window.clearTimeout(state.orientationTimer);
  if (state.sensorEnabled && state.started) {
    await enableOrientationSensor();
    if (state.faceDown && state.song) {
      state.orientationTimer = window.setTimeout(() => {
        if (state.sensorEnabled && state.faceDown) startPlayback();
      }, ORIENTATION_DEBOUNCE_MS);
    }
  } else {
    window.removeEventListener("deviceorientation", onOrientation);
    if (state.playing) pausePlayback("Umdreh-Erkennung ausgeschaltet.");
  }
});

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(error => {
      showMessage(`Offline-Speicherung konnte nicht aktiviert werden: ${error.message}`, true);
    });
  });
}

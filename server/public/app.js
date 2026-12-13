'use strict';

const $ = (id) => document.getElementById(id);

// -------- Estado y helpers --------
function fmtAge(ms) {
  if (ms == null) return '--';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `hace ${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `hace ${m}m`;
  const h = Math.floor(m / 60);
  return `hace ${h}h`;
}

function fmtUptime(ms) {
  if (!Number.isFinite(ms)) return '--';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return res.json();
}

// -------- Refresco del estado --------
async function refreshState() {
  try {
    const s = await api('/api/state');
    const badge = $('status');
    if (s.online) {
      badge.textContent = 'ONLINE';
      badge.className = 'badge badge-on';
    } else {
      badge.textContent = 'OFFLINE';
      badge.className = 'badge badge-off';
    }

    const r = s.latest;
    if (r) {
      $('temp').textContent = r.temp_c != null ? r.temp_c.toFixed(2) : '--';
      $('output').textContent = r.output_state ? r.output_state.toUpperCase() : '--';
      $('ssid').textContent = r.ssid || '--';
      $('rssi').textContent = r.rssi != null ? r.rssi : '--';
      $('ip').textContent = r.ip || '--';
      $('lastseen').textContent = fmtAge(s.serverTime - r.ts);
      $('uptime').textContent = fmtUptime(r.uptime_ms);
    }

    const d = s.desiredOutput;
    $('cmd-hint').textContent = d
      ? `Forzando salida a "${d.toUpperCase()}" (el ESP32 lo aplica en el próximo push).`
      : 'Sin comando forzado (modo Auto).';
  } catch (e) {
    $('status').textContent = 'ERROR';
    $('status').className = 'badge badge-off';
  }
}

async function sendCommand(output) {
  await api('/api/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ output }),
  });
  refreshState();
}

$('btn-on').addEventListener('click', () => sendCommand('on'));
$('btn-off').addEventListener('click', () => sendCommand('off'));
$('btn-clear').addEventListener('click', () => sendCommand(null));

// -------- Chart de temperatura (canvas nativo) --------
const canvas = $('chart');
const ctx = canvas.getContext('2d');

const plot = $('chart-plot');
const guide = $('chart-guide');
const detail = $('chart-detail');
const announcement = $('chart-announcement');
const temperatureFormat = new Intl.NumberFormat('es', {
  minimumFractionDigits: 1, maximumFractionDigits: 2,
});
const dateFormat = new Intl.DateTimeFormat('es', {
  day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const timeFormat = new Intl.DateTimeFormat('es', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const dayTimeFormat = new Intl.DateTimeFormat('es', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

let historyPoints = [];
let readings = [];
let geometry;
let activeIndex = -1;
let selectionMode;
let requestId = 0;
let displayedRange;
let tablePage = 0;
const range = $('range');
const PAGE_SIZE = 50;

function formatTemperature(value) {
  return `${temperatureFormat.format(value)} °C`;
}

function renderReadingsTable() {
  if (!$('readings-details').open) return;
  const totalPages = Math.max(1, Math.ceil(historyPoints.length / PAGE_SIZE));
  tablePage = Math.max(0, Math.min(tablePage, totalPages - 1));
  const start = historyPoints.length - 1 - tablePage * PAGE_SIZE;
  const end = Math.max(-1, start - PAGE_SIZE);
  const rows = [];
  for (let i = start; i > end; i--) {
    const point = historyPoints[i];
    const tr = document.createElement('tr');
    const time = document.createElement('td');
    const temperature = document.createElement('td');
    time.textContent = dateFormat.format(point.ts);
    temperature.textContent = Number.isFinite(point.temp_c)
      ? formatTemperature(point.temp_c) : 'Sin lectura';
    tr.append(time, temperature);
    rows.push(tr);
  }
  if (!rows.length) {
    const tr = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 2;
    cell.textContent = 'No hay lecturas en este período.';
    tr.append(cell);
    rows.push(tr);
  }
  $('readings-body').replaceChildren(...rows);
  const pageText = `Página ${tablePage + 1} de ${totalPages}`;
  if ($('readings-page').textContent !== pageText) $('readings-page').textContent = pageText;
  $('readings-prev').disabled = tablePage === 0;
  $('readings-next').disabled = tablePage >= totalPages - 1;
}

$('readings-details').addEventListener('toggle', renderReadingsTable);
$('readings-prev').addEventListener('click', () => { tablePage--; renderReadingsTable(); });
$('readings-next').addEventListener('click', () => { tablePage++; renderReadingsTable(); });

function showReading(index, mode) {
  activeIndex = index;
  selectionMode = index < 0 ? undefined : mode;
  guide.hidden = detail.hidden = index < 0;
  if (index < 0) {
    announcement.textContent = '';
    return;
  }

  const reading = readings[index];
  const { x, y, top, bottom } = geometry;
  const px = x(reading.ts);
  const py = y(reading.temp_c);
  guide.style.left = `${px}px`;
  guide.style.top = `${top}px`;
  guide.style.height = `${bottom - top}px`;
  $('chart-dot').style.top = `${py - top}px`;

  const temperature = formatTemperature(reading.temp_c);
  const timestamp = dateFormat.format(reading.ts);
  $('chart-value').textContent = temperature;
  $('chart-time').textContent = timestamp;
  $('chart-time').dateTime = new Date(reading.ts).toISOString();
  if (mode === 'keyboard') announcement.textContent = `${temperature} · ${timestamp}`;
}

const minSpan = 60000;
const secondsFormat = new Intl.DateTimeFormat('es', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
let viewport = null;
let visiblePoints = [];
let frame;
function fullView() {
  const start = historyPoints[0]?.ts ?? 0;
  return { start, span: (historyPoints.at(-1)?.ts ?? start) - start };
}

function setViewport(start, span) {
  const full = fullView();
  span = Math.max(minSpan, span);
  viewport = span >= full.span ? null : {
    start: Math.max(full.start, Math.min(start, full.start + full.span - span)), span,
  };
}

function updateView() {
  const selected = readings[activeIndex];
  const { start, span } = viewport ?? fullView();
  visiblePoints = viewport ? historyPoints.filter(p => p.ts >= start && p.ts <= start + span) : historyPoints;
  readings = visiblePoints.filter(p => Number.isFinite(p.temp_c));
  activeIndex = selected ? readings.findIndex(p =>
    p.ts === selected.ts && p.temp_c === selected.temp_c) : -1;
  if (activeIndex < 0) showReading(-1);
  $('zoom-in').disabled = span <= minSpan;
  $('zoom-out').disabled = $('zoom-reset').disabled = !viewport;
  canvas.classList.toggle('zoomed', !!viewport);
  let minPoint;
  let maxPoint;
  let sum = 0;
  for (const point of readings) {
    if (!minPoint || point.temp_c < minPoint.temp_c) minPoint = point;
    if (!maxPoint || point.temp_c > maxPoint.temp_c) maxPoint = point;
    sum += point.temp_c;
  }
  $('chart-min').textContent = minPoint ? formatTemperature(minPoint.temp_c) : '—';
  $('chart-max').textContent = maxPoint ? formatTemperature(maxPoint.temp_c) : '—';
  $('chart-min-time').textContent = minPoint ? dateFormat.format(minPoint.ts) : '';
  $('chart-max-time').textContent = maxPoint ? dateFormat.format(maxPoint.ts) : '';
  $('chart-avg').textContent = readings.length ? formatTemperature(sum / readings.length) : '—';
  drawChart();
}

function zoom(factor, anchor = .5, target = anchor) {
  const view = viewport ?? fullView();
  const span = Math.max(minSpan, view.span * factor);
  setViewport(view.start + anchor * view.span - target * span, span);
  showReading(-1);
  if (!frame) frame = requestAnimationFrame(() => {
    frame = undefined;
    updateView();
  });
}

$('zoom-in').onclick = () => zoom(.5);
$('zoom-out').onclick = () => zoom(2);
$('zoom-reset').onclick = () => { viewport = null; updateView(); };

function drawChart() {
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const left = 48;
  const right = width - 12;
  const top = 28;
  const bottom = height - 25;
  if (right <= left || bottom <= top) return;

  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const styles = getComputedStyle(document.documentElement);
  const muted = styles.getPropertyValue('--muted').trim();
  const accent = styles.getPropertyValue('--accent').trim();

  ctx.fillStyle = muted;
  ctx.font = '12px system-ui, sans-serif';
  if (!readings.length) {
    geometry = undefined;
    showReading(-1);
    ctx.textAlign = 'center';
    ctx.fillText('Sin lecturas de temperatura en este período', width / 2, height / 2, width - 12);
    return;
  }

  let min = Infinity;
  let max = -Infinity;
  for (const reading of readings) {
    min = Math.min(min, reading.temp_c);
    max = Math.max(max, reading.temp_c);
  }
  const step = Math.max(1, Math.ceil((max - min) / 4 * 10)) / 10;
  const lower = Math.floor(min / step) * step - step;
  const upper = Math.ceil(max / step) * step + step;
  const { start, span } = viewport ?? fullView();
  const end = start + span;
  const x = (ts) => start === end ? (left + right) / 2 :
    left + (ts - start) / (end - start) * (right - left);
  const y = (value) => bottom - (value - lower) / (upper - lower) * (bottom - top);
  geometry = { x, y, left, right, top, bottom };

  ctx.strokeStyle = styles.getPropertyValue('--border').trim();
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  ctx.fillText('°C', left - 6, 14);
  const intervals = Math.round((upper - lower) / step);
  for (let i = 0; i <= intervals; i++) {
    const value = lower + i * step;
    const py = y(value);
    ctx.beginPath();
    ctx.moveTo(left, py);
    ctx.lineTo(right, py);
    ctx.stroke();
    ctx.fillText(temperatureFormat.format(Math.abs(value) < 1e-9 ? 0 : value), left - 6, py + 4, left - 8);
  }

  const crossesDay = new Date(start).toDateString() !== new Date(end).toDateString();
  const tickFormat = span < 360000 ? secondsFormat : crossesDay ? dayTimeFormat : timeFormat;
  const tickWidth = span < 360000 ? 82 : crossesDay ? 122 : 64;
  const tickCount = Math.max(1, Math.min(6, Math.floor((right - left) / tickWidth) - 1));
  for (let i = 0; i <= tickCount; i++) {
    if (start === end && i > 0) break;
    const ts = start + (end - start) * i / tickCount;
    ctx.textAlign = start === end ? 'center' : i === 0 ? 'left' : i === tickCount ? 'right' : 'center';
    ctx.fillText(tickFormat.format(ts), x(ts), height - 6, Math.min(tickWidth - 12, (right - left) / 2 - 4));
  }

  ctx.strokeStyle = ctx.fillStyle = accent;
  ctx.lineWidth = 2;
  ctx.beginPath();
  const intervalsBetweenReadings = [];
  for (let i = 1; i < historyPoints.length; i++) {
    const interval = historyPoints[i].ts - historyPoints[i - 1].ts;
    if (interval > 0) intervalsBetweenReadings.push(interval);
  }
  intervalsBetweenReadings.sort((a, b) => a - b);
  const typicalInterval = intervalsBetweenReadings.length >= 3
    ? intervalsBetweenReadings[Math.floor(intervalsBetweenReadings.length / 2)] : 10000;
  const gapLimit = Math.min(300000, Math.max(60000, typicalInterval * 3));
  let previous = null;
  let segmentFirst = null;
  let segmentLength = 0;
  const isolated = [];
  for (let i = 0; i < visiblePoints.length; i++) {
    const point = visiblePoints[i];
    if (!Number.isFinite(point.temp_c)) {
      if (segmentLength === 1) isolated.push(segmentFirst);
      previous = null;
      segmentLength = 0;
      continue;
    }
    if (previous && point.ts - previous.ts <= gapLimit) {
      ctx.lineTo(x(point.ts), y(point.temp_c));
      segmentLength++;
    } else {
      if (segmentLength === 1) isolated.push(segmentFirst);
      ctx.moveTo(x(point.ts), y(point.temp_c));
      segmentFirst = point;
      segmentLength = 1;
    }
    previous = point;
  }
  if (segmentLength === 1) isolated.push(segmentFirst);
  ctx.stroke();
  for (const point of isolated) {
    ctx.beginPath();
    ctx.arc(x(point.ts), y(point.temp_c), 3, 0, Math.PI * 2);
    ctx.fill();
  }

  if (activeIndex >= 0) showReading(activeIndex, selectionMode);
}

function inspectPointer(event, mode) {
  if (!geometry) return;
  const rect = canvas.getBoundingClientRect();
  const px = event.clientX - rect.left;
  const py = event.clientY - rect.top;
  const { left, right, top, bottom, x } = geometry;
  if (px < left || px > right || py < top || py > bottom) {
    showReading(-1);
    return;
  }

  let low = 0;
  let high = readings.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (x(readings[mid].ts) < px) low = mid + 1;
    else high = mid;
  }
  const index = low > 0 && px - x(readings[low - 1].ts) <= x(readings[low].ts) - px ? low - 1 : low;
  if (index !== activeIndex || mode !== selectionMode) showReading(index, mode);
}

function fraction(clientX) {
  const rect = canvas.getBoundingClientRect();
  return Math.max(0, Math.min(1, (clientX - rect.left - 48) / Math.max(1, rect.width - 60)));
}

canvas.addEventListener('wheel', event => {
  if (!event.deltaY || fullView().span <= minSpan || (!viewport && event.deltaY > 0)) return;
  event.preventDefault();
  const delta = event.deltaY * (event.deltaMode ? 16 : 1);
  zoom(Math.exp(Math.max(-1, Math.min(1, delta / 400))), fraction(event.clientX));
}, { passive: false });

const pointers = new Map();
let dragged = false;
canvas.addEventListener('pointerdown', event => {
  if (event.button !== 0 || pointers.size >= 2) return;
  canvas.setPointerCapture(event.pointerId);
  pointers.set(event.pointerId, event);
  dragged = pointers.size > 1;
});
canvas.addEventListener('pointermove', event => {
  const prev = pointers.get(event.pointerId);
  if (!prev) {
    if (!pointers.size && event.pointerType !== 'touch') inspectPointer(event, 'hover');
    return;
  }
  if (!dragged && Math.hypot(event.clientX - prev.clientX, event.clientY - prev.clientY) < 5) return;
  dragged = true;
  pointers.set(event.pointerId, event);
  if (pointers.size === 2) {
    const other = [...pointers.values()].find(p => p !== event);
    const distance = p => Math.max(1, Math.hypot(p.clientX - other.clientX, p.clientY - other.clientY));
    const center = p => fraction((p.clientX + other.clientX) / 2);
    zoom(distance(prev) / distance(event), center(prev), center(event));
  } else if (viewport) {
    zoom(1, fraction(prev.clientX), fraction(event.clientX));
  }
});
canvas.addEventListener('pointerleave', () => {
  if (selectionMode === 'hover') showReading(-1);
});
canvas.addEventListener('pointerup', event => {
  if (pointers.delete(event.pointerId) && !dragged && event.pointerType === 'touch') {
    inspectPointer(event, 'touch');
  }
});
canvas.addEventListener('lostpointercapture', event => pointers.delete(event.pointerId));
canvas.addEventListener('blur', () => {
  if (selectionMode === 'keyboard') showReading(-1);
});
canvas.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') showReading(-1);
  if (!geometry || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const step = event.key === 'ArrowRight' ? 1 : -1;
  const index = activeIndex < 0 ? (step > 0 ? 0 : readings.length - 1) :
    Math.max(0, Math.min(activeIndex + step, readings.length - 1));
  showReading(index, 'keyboard');
});

async function refreshChart() {
  const minutes = range.value;
  const id = ++requestId;
  try {
    const points = await api(`/api/history?minutes=${minutes}`);
    if (id !== requestId) return;
    if (displayedRange !== minutes) viewport = null;
    historyPoints = points;
    displayedRange = minutes;
    if (viewport) setViewport(viewport.start, viewport.span);
    updateView();
    $('chart-error').hidden = true;
    renderReadingsTable();
  } catch (error) {
    if (id === requestId) $('chart-error').hidden = false;
  }
}

range.addEventListener('change', () => {
  showReading(-1);
  tablePage = 0;
  refreshChart();
});
new ResizeObserver(drawChart).observe(plot);

// -------- Loop de refresco --------
refreshState();
refreshChart();
setInterval(refreshState, 5000);
setInterval(refreshChart, 15000);

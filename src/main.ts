import './style.css';
import WebGL from 'three/addons/capabilities/WebGL.js';
import { createGlobe } from './globe';
import { feedUrl, MAGNITUDES, magnitudeHue, PERIOD_MS, PERIODS, parseFeed, stepReplay, timeAgo, type MagFilter, type Period, type Quake } from './quakes';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const retry = $<HTMLButtonElement>('retry');
const periodSel = $<HTMLSelectElement>('period');
const magSel = $<HTMLSelectElement>('mag');
const top = $<HTMLOListElement>('top');
const detail = $('detail');

const fill = (sel: HTMLSelectElement, options: Record<string, string>, value: string) =>
  sel.append(...Object.entries(options).map(([v, label]) => new Option(label, v, false, v === value)));
fill(periodSel, PERIODS, 'day');
fill(magSel, MAGNITUDES, '2.5');
const narrow = matchMedia('(max-width: 640px)');
// Phones in portrait or landscape: start with the list collapsed so it doesn't cover the header.
if (matchMedia('(max-width: 640px), (max-height: 500px)').matches) $<HTMLDetailsElement>('top-details').open = false;

// Phones: fit the globe between the header and the (collapsed) bottom panel instead of under them.
// Runs before createGlobe, which fits the camera to the container's initial size.
const header = document.querySelector('header')!;
const listPanel = document.querySelector('aside')!;
const collapsedListTop = innerHeight - listPanel.getBoundingClientRect().top;
function layoutGlobe() {
  const g = $('globe').style;
  g.top = narrow.matches ? `${header.getBoundingClientRect().bottom}px` : '';
  g.bottom = narrow.matches ? `${collapsedListTop}px` : '';
}
layoutGlobe();
addEventListener('resize', layoutGlobe);
new ResizeObserver(layoutGlobe).observe(header); // the status line may wrap once data loads

const hsl = (mag: number) => `hsl(${magnitudeHue(mag) * 360} 90% 55%)`;
const dateFmt = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZoneName: 'short', // can't be combined with dateStyle/timeStyle
});
const clockFmt = new Intl.DateTimeFormat('es', { timeStyle: 'short' });

let current: Quake[] = [];
let selectedId: string | null = null;

function showDetail(q: Quake | null) {
  selectedId = q?.id ?? null;
  globe?.select(q);
  detail.hidden = !q;
  if (!q) return;
  $('d-dot').style.background = hsl(q.mag);
  $('d-mag').textContent = `M${q.mag.toFixed(1)}`;
  $('d-place').textContent = q.place;
  $('d-time').textContent = `${timeAgo(q.time)} · ${dateFmt.format(q.time)}`;
  $('d-depth').textContent = `${q.depth.toFixed(1)} km`;
  $('d-coords').textContent = `${Math.abs(q.lat).toFixed(2)}° ${q.lat >= 0 ? 'N' : 'S'}, ${Math.abs(q.lon).toFixed(2)}° ${q.lon >= 0 ? 'E' : 'O'}`;
  $<HTMLAnchorElement>('d-link').href = q.url;
}
$('close').addEventListener('click', () => showDetail(null));
addEventListener('keydown', (e) => e.key === 'Escape' && showDetail(null));

function renderTop(quakes: Quake[]) {
  top.replaceChildren(
    ...quakes.slice(0, 5).map((q) => {
      const dot = Object.assign(document.createElement('span'), { className: 'dot' });
      dot.style.background = hsl(q.mag);
      const mag = Object.assign(document.createElement('strong'), { textContent: q.mag.toFixed(1) });
      const place = Object.assign(document.createElement('span'), { className: 'place', textContent: q.place });
      const btn = document.createElement('button');
      btn.append(dot, mag, place);
      btn.addEventListener('click', () => showDetail(q));
      const li = document.createElement('li');
      li.append(btn);
      return li;
    }),
  );
  if (!quakes.length) top.innerHTML = '<li class="empty">Sin sismos con estos filtros.</li>';
}

// Timeline: cursor === null means live (whole period). The replay lasts REPLAY_MS whatever the period.
const REPLAY_MS = 20_000;
const playBtn = $<HTMLButtonElement>('play');
const range = $<HTMLInputElement>('range');
const when = $('when');
const shortFmt = new Intl.DateTimeFormat('es', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
let start = 0;
let end = 0;
let cursor: number | null = null;
let playing = false;

function renderTimeline() {
  const at = cursor ?? end;
  range.value = String(at);
  const label =
    cursor === null
      ? 'En vivo · todo el periodo'
      : `${shortFmt.format(at)} · ${current.filter((q) => q.time <= at).length} sismos`;
  when.textContent = label;
  when.classList.toggle('live', cursor === null);
  range.setAttribute('aria-valuetext', label);
  playBtn.textContent = playing ? '❚❚' : '▶';
  playBtn.setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir el periodo');
  globe?.setTimeline(cursor, (end - start) * (1500 / REPLAY_MS)); // a ring lasts 1.5 s of replay
}

let last = 0;
function tick(now: number) {
  if (!playing) return;
  cursor = stepReplay(cursor ?? start, now - last, start, end, REPLAY_MS);
  last = now;
  if (cursor === null) playing = false;
  renderTimeline();
  if (playing) requestAnimationFrame(tick);
}

playBtn.addEventListener('click', () => {
  playing = !playing;
  if (playing) {
    if (cursor === null) cursor = start; // from live: replay from the beginning
    last = performance.now();
    requestAnimationFrame(tick);
  }
  renderTimeline();
});
range.addEventListener('input', () => {
  playing = false;
  const v = Number(range.value);
  cursor = v >= end ? null : v;
  renderTimeline();
});

let controller: AbortController | null = null;
async function load() {
  controller?.abort();
  controller = new AbortController();
  status.textContent = 'Cargando…';
  retry.hidden = true;
  try {
    const res = await fetch(feedUrl(magSel.value as MagFilter, periodSel.value as Period), { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    current = parseFeed(await res.json());
    globe?.setQuakes(current);
    renderTop(current);
    end = Date.now();
    start = end - PERIOD_MS[periodSel.value as Period];
    range.min = String(start);
    range.max = String(end);
    if (cursor !== null && cursor < start) cursor = start;
    renderTimeline();
    const max = current[0] ? ` · máx. M${current[0].mag.toFixed(1)}` : '';
    status.textContent = `${current.length.toLocaleString('es')} sismos${max} · ${clockFmt.format(Date.now())}`;
    // Keep the open detail across refreshes if the event is still in the feed.
    showDetail(current.find((q) => q.id === selectedId) ?? null);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return;
    console.error(err);
    status.textContent = 'No se pudieron cargar los datos.';
    retry.hidden = false;
  }
}

const globe = WebGL.isWebGL2Available() ? createGlobe($('globe'), showDetail) : null;
if (!globe) $('globe').append(WebGL.getWebGL2ErrorMessage());

periodSel.addEventListener('change', load);
magSel.addEventListener('change', load);
retry.addEventListener('click', load);
setInterval(load, 5 * 60_000); // USGS updates every minute; 5 min is plenty for a viewer.
load();

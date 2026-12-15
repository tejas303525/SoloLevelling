// Face tab: on-device landmark analysis (MediaPipe), optional AI analysis (Claude), photo timeline.
// Depends on window.Ascend, which index.html sets up.
const A = window.Ascend;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const FACE_KEY = 'ascend.face.v1';
const KEY_KEY = 'ascend.apikey';
const MODEL = 'claude-opus-5-5';

/* ---------- Storage ---------- */
function loadEntries() { try { return JSON.parse(localStorage.getItem(FACE_KEY)) || []; } catch { return []; } }
function saveEntries(list) {
  try { localStorage.setItem(FACE_KEY, JSON.stringify(list)); window.AscendSync?.onFaceSave(); return true; }
  catch { A.toast('Storage full: delete old photos or export a backup'); return false; }
}
const getKey = () => { try { return localStorage.getItem(KEY_KEY) || ''; } catch { return ''; } };
const setKey = k => { try { k ? localStorage.setItem(KEY_KEY, k) : localStorage.removeItem(KEY_KEY); } catch {} };

/* ---------- Image helpers ---------- */
function loadImage(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => res(img); img.onerror = () => rej(new Error('Could not read that image'));
    img.src = url;
  });
}
function toCanvas(img, maxSide) {
  const s = Math.min(1, maxSide / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
  const c = document.createElement('canvas');
  c.width = Math.round((img.naturalWidth || img.width) * s); c.height = Math.round((img.naturalHeight || img.height) * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/* ---------- MediaPipe ---------- */
let landmarkerP = null;
function getLandmarker() {
  if (!landmarkerP) landmarkerP = (async () => {
    const { FaceLandmarker, FilesetResolver } = await import('./vendor/vision_bundle.mjs');
    const fileset = await FilesetResolver.forVisionTasks(new URL('vendor/wasm', location.href).href);
    return FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: new URL('models/face_landmarker.task', location.href).href },
      runningMode: 'IMAGE', numFaces: 2,
    });
  })().catch(e => { landmarkerP = null; throw e; });
  return landmarkerP;
}

/* ---------- Geometry ---------- */
const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const deg = r => r * 180 / Math.PI;

// Score a value against an ideal range: 1 inside, falling to 0 at `tol` outside it.
function fit(v, lo, hi, tol) {
  if (v >= lo && v <= hi) return 1;
  const off = v < lo ? lo - v : v - hi;
  return Math.max(0, 1 - off / tol);
}

function analyze(lm, w, h) {
  // Pixel coordinates.
  let P = lm.map(p => ({ x: p.x * w, y: p.y * h }));
  // Roll: angle of the line between the iris centres. Rotate so the eyes are level.
  const eyeR = P[468], eyeL = P[473];
  const roll = Math.atan2(eyeL.y - eyeR.y, eyeL.x - eyeR.x);
  const c = Math.cos(-roll), s = Math.sin(-roll), o = P[168];
  P = P.map(p => ({ x: o.x + (p.x - o.x) * c - (p.y - o.y) * s, y: o.y + (p.x - o.x) * s + (p.y - o.y) * c }));

  const W = d(P[234], P[454]);            // cheekbone width
  const L = d(P[10], P[152]);             // upper forehead to chin
  const J = d(P[172], P[397]);            // jaw width at the angles
  const F = d(P[54], P[284]);             // forehead width
  const yaw = (d(P[1], P[234]) - d(P[1], P[454])) / W;   // ~0 when facing the camera

  // Symmetry: mirror left/right landmark pairs across the midline.
  const mid = (P[10].x + P[168].x + P[152].x) / 3;
  const pairs = [[33, 263], [133, 362], [70, 300], [105, 334], [61, 291], [129, 358], [234, 454], [172, 397], [58, 288], [50, 280], [468, 473]];
  let asym = 0;
  for (const [a, b] of pairs) {
    asym += Math.hypot((P[a].x - mid) + (P[b].x - mid), P[a].y - P[b].y) / W;
  }
  asym /= pairs.length;
  const symmetry = Math.max(0, Math.min(100, 100 * (1 - asym * 4)));

  // Facial thirds (middle: brow to nose base, lower: nose base to chin).
  const middle = P[2].y - P[9].y, lower = P[152].y - P[2].y;
  const thirds = lower / middle;
  // Lower face: philtrum+upper lip vs lower lip+chin.
  const stomion = { x: (P[13].x + P[14].x) / 2, y: (P[13].y + P[14].y) / 2 };
  const chinRatio = (P[152].y - stomion.y) / (stomion.y - P[2].y);
  // Eyes.
  const tilt = (a, b, sign) => deg(Math.atan2(P[a].y - P[b].y, sign * (P[b].x - P[a].x)));
  const canthal = (tilt(133, 33, -1) + tilt(362, 263, 1)) / 2;  // + means outer corners higher
  const eyeW = (d(P[33], P[133]) + d(P[263], P[362])) / 2;
  const spacing = d(P[133], P[362]) / eyeW;                     // rule of fifths: ~1
  const noseW = d(P[64], P[294]) / d(P[133], P[362]);           // ~1
  const mouthW = d(P[61], P[291]) / d(P[468], P[473]);          // ~1
  const fwhr = W / (P[0].y - P[9].y);                           // width-to-height ratio
  const lipRatio = d(P[14], P[17]) / Math.max(1, d(P[0], P[13])); // lower lip / upper lip

  const ratio = L / W, jr = J / W, fr = F / W;
  let shape;
  // Landmark 10 sits below the hairline, so these length ratios run ~0.15 lower than tape-measure ones.
  if (ratio > 1.38) shape = 'Oblong';
  else if (jr > 0.88 && ratio < 1.25) shape = 'Square';
  else if (ratio < 1.12 && jr <= 0.88) shape = 'Round';
  else if (fr > jr + 0.06 && jr < 0.8) shape = 'Heart';
  else if (fr < 0.8 && jr < 0.8) shape = 'Diamond';
  else shape = 'Oval';

  const parts = [
    ['Symmetry', symmetry / 100],
    ['Thirds', fit(thirds, 0.95, 1.15, 0.35)],
    ['Lower face', fit(chinRatio, 1.8, 2.3, 0.8)],
    ['Eye spacing', fit(spacing, 0.95, 1.25, 0.4)],
    ['Nose width', fit(noseW, 0.95, 1.25, 0.4)],
    ['Mouth width', fit(mouthW, 0.95, 1.2, 0.4)],
    ['Canthal tilt', fit(canthal, 2, 8, 8)],
    ['Lip ratio', fit(lipRatio, 1.3, 2.0, 1.0)],
  ];
  const score = Math.round(10 * (1 + 9 * parts.reduce((s, [, v]) => s + v, 0) / parts.length)) / 10;

  const warnings = [];
  if (Math.abs(deg(roll)) > 6) warnings.push(`Head tilted ${Math.abs(deg(roll)).toFixed(0)}°. Hold your head level.`);
  if (Math.abs(yaw) > 0.12) warnings.push('Face is turned to one side. Look straight at the camera.');
  if (W < 160) warnings.push('Face is small in the frame. Move closer for better accuracy.');

  return {
    shape, score, symmetry: Math.round(symmetry),
    metrics: {
      'Face length / width': ratio.toFixed(2), 'Jaw / cheek width': jr.toFixed(2), 'Forehead / cheek width': fr.toFixed(2),
      'Lower / middle third': thirds.toFixed(2), 'Chin / upper lip': chinRatio.toFixed(2),
      'Canthal tilt': canthal.toFixed(1) + '°', 'Eye spacing (eye widths)': spacing.toFixed(2),
      'Nose / eye gap': noseW.toFixed(2), 'Mouth / pupil distance': mouthW.toFixed(2),
      'fWHR': fwhr.toFixed(2), 'Lower / upper lip': lipRatio.toFixed(2),
    },
    parts: parts.map(([n, v]) => [n, Math.round(v * 100)]),
    raw: { ratio, jr, fr, thirds, chinRatio, canthal, fwhr },
    warnings,
  };
}

/* ---------- Rule-based suggestions ---------- */
const SHAPE_TIPS = {
  Oval: ['Most haircuts suit you. A textured crop or a side part keeps it balanced.', 'Any frame works. Avoid frames wider than your cheekbones.', 'Short boxed beard or clean stubble.'],
  Round: ['Add height on top (quiff, pompadour) and keep the sides short to lengthen the face.', 'Angular or rectangular frames.', 'Beard longer at the chin and shorter on the cheeks to create angles.'],
  Square: ['Soft texture on top. A side part or a slightly longer fringe softens the jaw.', 'Round or oval frames.', 'Keep it short. Stubble shows off a strong jaw.'],
  Oblong: ['Avoid tall styles. Keep fuller sides and a fringe to shorten the face.', 'Deep, oversized frames.', 'Fuller beard on the cheeks adds width.'],
  Heart: ['Medium length with volume lower down. Avoid very short sides.', 'Bottom-heavy or rimless frames.', 'A fuller beard adds width to a narrow chin.'],
  Diamond: ['A fringe or textured top to widen the forehead. Keep some fullness at the sides.', 'Oval or browline frames.', 'A full beard balances wide cheekbones.'],
};
function ruleSuggestions(r) {
  const out = [];
  const [hair, glasses, beard] = SHAPE_TIPS[r.shape];
  out.push({ title: `Haircut for ${/^[AEIOU]/.test(r.shape) ? "an" : "a"} ${r.shape.toLowerCase()} face`, detail: hair + ' Get it trimmed every 4–6 weeks.', rank: 'D', stat: 'CHA', daily: false });
  out.push({ title: 'Beard / stubble shape', detail: beard + ' Trim the neckline 1–2 fingers above the Adam\'s apple.', rank: 'E', stat: 'CHA', daily: false });
  out.push({ title: 'Glasses / sunglasses', detail: glasses, rank: 'E', stat: 'CHA', daily: false });
  out.push({ title: 'Sunscreen SPF 30+ every morning', detail: 'The best-evidenced habit against skin ageing and uneven tone.', rank: 'E', stat: 'VIT', daily: true });
  out.push({ title: 'Skincare: cleanse + moisturise at night', detail: 'A gentle cleanser and a plain moisturiser. Add a retinoid later if your skin tolerates it.', rank: 'E', stat: 'VIT', daily: true });
  if (r.raw.jr < 0.8 || r.raw.chinRatio < 1.8) {
    out.push({ title: '30 min cardio / steps target', detail: 'Lowering body fat is the most reliable way to make the jaw and cheekbones more visible.', rank: 'C', stat: 'STR', daily: true });
  }
  out.push({ title: 'Sleep 7–9 hours', detail: 'Reduces under-eye darkness and puffiness. Puffiness hides facial structure.', rank: 'D', stat: 'VIT', daily: true });
  out.push({ title: 'Posture: chin tucks 3×10', detail: 'Forward head posture softens the jawline in photos and in person.', rank: 'E', stat: 'DIS', daily: true });
  out.push({ title: 'Brow tidy-up', detail: 'Remove only the stray hairs between and below the brows. Keep the shape natural.', rank: 'E', stat: 'CHA', daily: false });
  return out;
}

/* ---------- AI analysis ---------- */
const AI_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['analyzable', 'photo_quality', 'score', 'score_reason', 'observations', 'suggestions'],
  properties: {
    analyzable: { type: 'boolean', description: 'false if no single clear adult face is visible' },
    photo_quality: { type: 'string' },
    score: { type: 'number', description: 'Overall 1.0 to 10.0, one decimal' },
    score_reason: { type: 'string' },
    observations: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['area', 'note'],
      properties: { area: { type: 'string' }, note: { type: 'string' } } } },
    suggestions: { type: 'array', items: { type: 'object', additionalProperties: false,
      required: ['title', 'detail', 'rank', 'stat', 'daily'],
      properties: {
        title: { type: 'string' }, detail: { type: 'string' },
        rank: { type: 'string', enum: ['E', 'D', 'C', 'B', 'A', 'S'] },
        stat: { type: 'string', enum: ['STR', 'INT', 'VIT', 'DIS', 'CHA'] },
        daily: { type: 'boolean' } } } },
  },
};
const SYSTEM = `You are a frank, practical appearance coach inside a self-improvement app. The user uploads their own photo and wants an honest assessment and a plan to look their best.

Rules:
- Assess what is visible: skin (texture, acne, redness, under-eyes), hair and hairline, facial hair, eyebrows, teeth if visible, facial leanness, posture, grooming and style.
- Give an honest overall score from 1.0 to 10.0 for how the person presents in this photo, and explain it briefly. Mention that lighting, angle and lens affect it.
- Suggestions must be specific, actionable and safe. Prefer evidence-based basics: skincare and sunscreen, haircut and beard shaping, body-fat reduction, sleep, posture, dental hygiene, eyebrow grooming and clothing. You may mention seeing a dermatologist, dentist or barber.
- Never recommend harmful or unproven practices (bone smashing, mewing as a jaw-reshaping method, crash diets, unprescribed drugs or steroids, DIY procedures). Do not push cosmetic surgery.
- Never treat ethnicity, skin colour or features tied to ancestry as flaws.
- If no single clear face is visible, or the person appears to be under 18, set analyzable to false, score to 0, and return no suggestions.
- 4 to 8 suggestions. Map each to a quest: rank E (2 min) to S (major multi-week project), stat STR (fitness), INT (learning), VIT (health/skin/sleep), DIS (habits/grooming), CHA (style/presentation); daily true for daily habits.`;

let AnthropicP = null;
async function aiAnalyze(canvas) {
  const key = getKey();
  if (!key) throw new Error('Add your Anthropic API key first (AI settings below).');
  if (!AnthropicP) AnthropicP = import('./vendor/anthropic.mjs').then(m => m.Anthropic);
  const Anthropic = await AnthropicP;
  const client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
  const data = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  let res;
  try {
    res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: AI_SCHEMA } },
      system: SYSTEM,
      messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
        { type: 'text', text: 'Analyse my face and give me my lookmaxxing plan.' },
      ] }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('API key rejected. Check it in AI settings.');
    if (e instanceof Anthropic.RateLimitError) throw new Error('Rate limited. Try again in a minute.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error('No connection to the API.');
    if (e instanceof Anthropic.APIError) throw new Error(`API error ${e.status}: ${e.message}`);
    throw e;
  }
  if (res.stop_reason === 'refusal') throw new Error('The AI declined to analyse this photo.');
  if (res.stop_reason === 'max_tokens') throw new Error('The AI response was cut off. Try again.');
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
  const out = JSON.parse(text);
  out.score = Math.max(0, Math.min(10, Number(out.score) || 0));
  out.model = res.model;
  return out;
}

/* ---------- Rendering ---------- */
let current = null;   // { canvas, local, ai, entryId }

function drawOverlay(canvas, lm) {
  const v = $('faceCanvas');
  v.width = canvas.width; v.height = canvas.height;
  const g = v.getContext('2d');
  g.drawImage(canvas, 0, 0);
  if (!lm) return;
  g.fillStyle = 'rgba(79,163,255,.8)';
  const r = Math.max(1, canvas.width / 400);
  for (const p of lm) { g.beginPath(); g.arc(p.x * canvas.width, p.y * canvas.height, r, 0, 7); g.fill(); }
}

function suggestionRows(list, prefix) {
  return list.map((s, i) => `<div class="quest">
    <div class="rank" style="color:var(--${s.rank})">${s.rank}</div>
    <div class="info"><div class="title">${esc(s.title)}</div><div class="muted">${esc(s.detail)}</div>
      <div class="muted">${A.STATS[s.stat] || s.stat}${s.daily ? ' · daily' : ''}</div></div>
    <button class="ghost" data-addq="${prefix}:${i}">+ Quest</button></div>`).join('');
}

function renderResult() {
  const box = $('faceResult');
  if (!current) { box.innerHTML = ''; return; }
  const r = current.local;
  let html = '';
  if (r) {
    html += `<div class="win"><div class="tag">[ Analysis · on device ]</div>
      ${r.warnings.map(w => `<p class="neg">⚠ ${esc(w)}</p>`).join('')}
      <div class="row between" style="margin-top:8px">
        <div><div class="muted">Face shape</div><div class="big" style="font-size:24px">${r.shape}</div></div>
        <div style="text-align:right"><div class="muted">Proportion score</div><div class="big gold" style="font-size:24px">${r.score.toFixed(1)}</div></div>
      </div>
      <p class="muted">Geometry only: symmetry and classic proportion ratios. It doesn't consider skin, hair, grooming or style. Use AI analysis for those.</p>
      <div class="stats">${r.parts.map(([n, v]) => `<div class="stat"><span>${n}</span><b>${v}%</b></div>`).join('')}</div>
      <details style="margin-top:10px"><summary class="muted">Raw measurements</summary>
        <div class="stats">${Object.entries(r.metrics).map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join('')}</div></details>
    </div>
    <div class="win"><h2>Suggestions</h2>${suggestionRows(current.rules, 'r')}</div>`;
  }
  const ai = current.ai;
  html += `<div class="win"><div class="tag">[ AI analysis ]</div>`;
  if (ai && !ai.analyzable) {
    html += `<p>The AI could not analyse this photo. ${esc(ai.photo_quality)}</p>`;
  } else if (ai) {
    html += `<div class="row between" style="margin-top:8px"><div class="muted">Overall score</div><div class="big gold">${ai.score.toFixed(1)}</div></div>
      <p>${esc(ai.score_reason)}</p><p class="muted">Photo: ${esc(ai.photo_quality)}</p>
      ${ai.observations.map(o => `<div class="stat"><span>${esc(o.area)}</span><span style="text-align:right;max-width:65%">${esc(o.note)}</span></div>`).join('')}
      <h2 style="margin-top:14px">AI plan</h2>${suggestionRows(ai.suggestions, 'a')}`;
  } else {
    html += `<p class="muted">Sends this photo to Claude (${MODEL}) using your API key for feedback on skin, hair, grooming and style. Each run costs a few cents.</p>
      <button class="primary" id="aiBtn">Run AI analysis</button>`;
  }
  html += `</div>`;
  box.innerHTML = html;
}

export function renderTimeline() {
  const list = loadEntries();
  $('faceTimeline').innerHTML = list.length ? list.map(e => `<div class="quest">
      <img src="${e.thumb}" alt="" style="width:56px;height:56px;object-fit:cover;border-radius:4px;border:1px solid #1d3a7a">
      <div class="info"><div class="title">${new Date(e.ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</div>
        <div class="muted">${e.local ? `${e.local.shape} · proportion ${e.local.score.toFixed(1)}` : ''}${e.ai && e.ai.analyzable ? ` · AI ${e.ai.score.toFixed(1)}` : ''}</div></div>
      <button class="ghost" data-fview="${e.id}">View</button>
      <button class="ghost" data-fdel="${e.id}" aria-label="Delete">✕</button></div>`).join('')
    : '<div class="empty">No photos yet. Take one every month with the same light and angle to track progress.</div>';
}

function persistCurrent() {
  if (!current || !current.local) return;
  const list = loadEntries();
  const thumb = toCanvas(current.canvas, 160).toDataURL('image/jpeg', 0.7);
  const entry = { id: current.entryId, ts: current.ts, thumb, local: current.local, rules: current.rules, ai: current.ai || null };
  const i = list.findIndex(e => e.id === entry.id);
  if (i >= 0) list[i] = entry; else list.unshift(entry);
  saveEntries(list);
  renderTimeline();
}

/* ---------- Flow ---------- */
async function handleFile(file) {
  if (!file) return;
  const status = $('faceStatus');
  try {
    status.textContent = 'Loading face model…';
    const img = await loadImage(file);
    const canvas = toCanvas(img, 1024);
    drawOverlay(canvas, null);
    $('faceCanvas').classList.remove('hidden');
    const lmk = await getLandmarker();
    status.textContent = 'Analysing…';
    const res = lmk.detect(canvas);
    const faces = res.faceLandmarks || [];
    if (!faces.length) { status.textContent = 'No face found. Use a clear, front-facing photo in good light.'; current = null; renderResult(); return; }
    drawOverlay(canvas, faces[0]);
    const local = analyze(faces[0], canvas.width, canvas.height);
    if (faces.length > 1) local.warnings.push('More than one face found. The analysis uses the largest one.');
    current = { canvas, local, rules: ruleSuggestions(local), ai: null, entryId: A.uid(), ts: Date.now() };
    status.textContent = '';
    renderResult();
    if ($('faceSave').checked) persistCurrent();
    A.addLog(`Face scan: ${local.shape}, proportion ${local.score.toFixed(1)}`); A.save(); A.render();
  } catch (e) {
    status.textContent = 'Error: ' + e.message;
  }
}

async function runAI() {
  if (!current) return;
  const btn = $('aiBtn'); if (btn) { btn.disabled = true; btn.textContent = 'Analysing… (up to a minute)'; }
  try {
    current.ai = await aiAnalyze(current.canvas);
    if ($('faceSave').checked) persistCurrent();
    if (current.ai.analyzable) { A.addLog(`AI face analysis: ${current.ai.score.toFixed(1)}`); A.save(); A.render(); }
    renderResult();
  } catch (e) {
    A.toast(e.message);
    if (btn) { btn.disabled = false; btn.textContent = 'Run AI analysis'; }
  }
}

function addQuestFrom(ref) {
  const [src, i] = ref.split(':');
  const s = (src === 'r' ? current.rules : current.ai.suggestions)[+i];
  if (!s) return;
  const S = A.state();
  if (S.quests.some(q => q.title === s.title)) { A.toast('That quest already exists'); return; }
  S.quests.push({ id: A.uid(), title: s.title, rank: s.rank, stat: s.stat, daily: !!s.daily,
    createdDay: A.dayStr(), lastDone: null, streak: 0, done: false });
  A.addLog(`New ${s.daily ? 'daily ' : ''}quest: ${s.title}`);
  A.save(); A.render(); A.toast('Added to Quests');
}

function init() {
  $('facePick').onclick = () => $('faceFile').click();
  $('faceFile').onchange = e => { handleFile(e.target.files[0]); e.target.value = ''; };
  $('apiKey').value = getKey() ? '••••••••' : '';
  $('apiKeySave').onclick = () => {
    const v = $('apiKey').value.trim();
    if (v && !v.startsWith('•')) { setKey(v); $('apiKey').value = '••••••••'; A.toast('API key saved on this device'); }
  };
  $('apiKeyClear').onclick = () => { setKey(''); $('apiKey').value = ''; A.toast('API key removed'); };

  document.body.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.id === 'aiBtn') runAI();
    else if (t.dataset.addq) addQuestFrom(t.dataset.addq);
    else if (t.dataset.fdel) {
      if (!confirm('Delete this photo and its results?')) return;
      saveEntries(loadEntries().filter(x => x.id !== t.dataset.fdel)); window.AscendSync?.onFaceDelete(t.dataset.fdel); renderTimeline();
    } else if (t.dataset.fview) {
      const en = loadEntries().find(x => x.id === t.dataset.fview); if (!en) return;
      // Only the thumbnail is stored, so show results with the small image.
      const img = new Image();
      img.onload = () => {
        const c = toCanvas(img, 160);
        current = { canvas: c, local: en.local, rules: en.rules, ai: en.ai, entryId: en.id, ts: en.ts };
        drawOverlay(c, null); $('faceCanvas').classList.remove('hidden');
        $('faceStatus').textContent = 'Saved result. AI analysis on a saved thumbnail is less accurate than on a fresh photo.';
        renderResult(); window.scrollTo(0, 0);
      };
      img.src = en.thumb;
    }
  });
  renderTimeline();
}
init();

window.AscendFace = { renderTimeline };

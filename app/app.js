import { createEngine, MORE } from './engine.js';
import { validatePack } from './pack.js';
import { openDb, savePack, getSentence, allNumbers, loadDeck, saveDeck, replaceDeck, loadSettings, saveSettings, loadToken, saveToken, loadSync } from './store.js';
import { mix, cost, planSession, render as stitch, toInt16, nextDay, cleanPrefs, sessionName, RATE, WEAK_MINUTES } from './session.js';
import { makeBackup, backupName, readBackup, newest, refusal, reminder } from './backup.js';
import { createVault, VaultError } from './vault.js';
import { syncNow, downloadPacks, versions, previewVersion, restoreVersion, edited, stamp } from './vaultsync.js';

const APP_VERSION = 8;                                  // keep in step with CACHE in sw.js (a test checks); shown on Home so you can tell which copy is running

const $ = id => document.getElementById(id);
const player = new Audio();
let E, db, deck, settings, numbers = [], card = null, blobUrl = null, busy = false, pending = null;
// The engine is made again whenever the target retention changes. cfg() is what the engine needs from the settings.
const useSettings = s => { if (!settings || s.retention !== settings.retention) E = createEngine(window.FSRS, { retention: s.retention }); settings = s; };
const cfg = () => ({ newPerDay: settings.newPerDay, startAt: settings.startAt });

const say = (el, text, bad = false) => { el.textContent = text; el.className = bad ? 'error' : ''; };
const clock = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const kindOf = n => { const c = deck.cards[n]; return !c ? 'new' : c.state === window.FSRS.State.Review ? 'review' : 'learning'; };
const KIND = { new: 'New', learning: 'Learning', review: 'Review' };
const count = cards => Object.keys(cards).length;
const when = iso => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

// ---------------------------------------------------------------- home

// Fills Home in without switching screens, so a sync that finishes in the background can refresh it wherever you are.
function fillHome() {
  const now = new Date(), c = E.counts(deck, numbers, now, cfg()), nx = E.next(deck, numbers, now, cfg()), p = E.plan(deck, numbers, now, cfg());
  $('c-new').textContent = c.new; $('c-learning').textContent = c.learning; $('c-review').textContent = c.review;
  $('status').textContent = numbers.length
    ? numbers.length + ' sentences on this phone (' + numbers[0] + ' to ' + numbers[numbers.length - 1] + ').'
    : 'No sentences on this phone yet. Tap Import sentences.';
  $('next-new').textContent = !numbers.length ? '' : p.pos === null ? 'All 3000 sentences have been started.'
    : !p.onPhone ? 'Next new sentence: ' + p.pos + ', which is not on this phone yet. Import it, or change the starting sentence in Settings.'
    : 'Next new sentence: ' + p.pos + '.' + (c.new ? '' : ' Today\'s new sentences are done.');
  $('learn-more').disabled = !p.more; $('learn-more').textContent = 'Learn more (+' + MORE + ' new sentences)';
  const ready = nx && nx.n !== undefined;
  $('study').disabled = !ready;
  $('study').textContent = ready ? 'Start studying' : nx ? 'Next card at ' + clock(nx.wait) : 'Nothing to study yet';
  const r = reminder(settings, count(deck.cards), now);
  $('nudge').hidden = !r; $('nudge-text').textContent = r || '';
  const al = E.readAlong(deck, numbers, now, cfg());
  $('to-along').disabled = !al.length;
  $('to-along').textContent = al.length || !numbers.length ? 'Read along' : 'Read along (no new sentences today)';
  $('to-hf').disabled = !numbers.length;
  $('sync-line').textContent = !vault ? 'Vault: not set up. Open Vault to connect.' : syncNote || (syncInfo ? 'Vault: last synced ' + when(syncInfo.lastSync) + '.' : 'Vault: connected, not synced yet.');
  $('ver').textContent = 'App version ' + APP_VERSION;
}

function showHome() {
  fillHome();
  $('review').hidden = $('backup').hidden = $('along').hidden = $('settings').hidden = $('hf').hidden = $('vault').hidden = true; $('home').hidden = false;
}

async function refresh() { numbers = await allNumbers(db); showHome(); }

// ---------------------------------------------------------------- sound

// The sound starts straight from a tap whenever the sentence is already in memory (iPhones require that).
function play(kind) {
  if (!card) return;
  try {
    player.pause();
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = URL.createObjectURL(new Blob([card.s[kind + '_audio']], { type: 'audio/mp4' }));
    player.src = blobUrl;
    player.play().then(() => say($('rmsg'), ''), () => say($('rmsg'), 'Tap the ' + (kind === 'en' ? 'English' : 'Vietnamese') + ' button to hear it.'));
  } catch { say($('rmsg'), 'The sound could not play. Tap the button again.', true); }
}

// ---------------------------------------------------------------- review

function render() {
  const now = new Date(), c = E.counts(deck, numbers, now, cfg()), done = !card;
  $('left').textContent = 'New ' + c.new + '  Learning ' + c.learning + '  Due ' + c.review;
  $('card').hidden = done; $('done').hidden = !done;
  $('reveal').hidden = done || card.revealed; $('grades').hidden = done || !card.revealed;
  $('undo').disabled = !deck.last || busy;
  $('review').classList.toggle('revealed', !done && card.revealed);
  if (done) return;
  $('kind').textContent = KIND[card.kind]; $('num').textContent = '#' + card.n;
  $('en').textContent = card.s.en_text; $('vi').textContent = card.s.vi_text;
  $('vi').hidden = $('pv').hidden = !card.revealed;
  if (card.revealed) E.preview(deck.cards[card.n] || null, now).forEach(p => { $('t' + p.rating).textContent = p.label; });
}

async function showCard(forced) {
  const nx = forced || E.next(deck, numbers, new Date(), cfg());
  if (!nx || nx.n === undefined) {
    card = null;
    $('done-text').textContent = nx ? 'Nothing more right now. The next card is due at ' + clock(nx.wait) + '.'
      : 'You have finished for now.' + (E.plan(deck, numbers, new Date(), cfg()).more ? ' For more new sentences, go to Home and tap Learn more.' : '');
    return render();
  }
  const s = await getSentence(db, nx.n);
  if (!s) { card = null; $('done-text').textContent = 'Sentence ' + nx.n + ' is missing from this phone. Import its pack from the home screen.'; return render(); }
  card = { n: nx.n, kind: nx.kind, s, revealed: false };
  say($('rmsg'), ''); render(); play('en');
}

function reveal() { card.revealed = true; render(); play('vi'); }

// A grade is saved before the next card appears; if saving fails the grade is not counted and nothing moves.
async function change(fn, forced) {
  if (busy) return;
  busy = true; $('undo').disabled = true;
  try {
    const next = fn(); await saveDeck(db, next); deck = next; graded = true;
    try { await showCard(forced && forced()); }
    catch { say($('rmsg'), 'Your grade was saved, but the next card could not be shown. Go back to Home and start again.', true); }
  } catch { say($('rmsg'), 'That could not be saved, so it was not counted. Try again.', true); }
  finally { busy = false; render(); }
}
const grade = g => change(() => E.review(deck, card.n, g, new Date()));
const undo = () => { const n = deck.last && deck.last.n; if (n) change(() => E.undo(deck), () => ({ n, kind: kindOf(n) })); };
// For undo, kindOf is read after the undo is saved, so it sees the restored card.

// ---------------------------------------------------------------- backup

function showBackupInfo() {
  const n = count(deck.cards);
  $('bk-last').textContent = !n ? 'Nothing to back up yet. Study some cards first.' : settings.lastBackup ? 'Last backup: ' + when(settings.lastBackup) + '.' : 'You have not backed up yet.';
  $('bk-export').disabled = !n;
}

function showBackup() {
  pending = null; $('bk-confirm').hidden = true; say($('bk-msg1'), ''); say($('bk-msg2'), '');
  showBackupInfo(); $('bk-days').value = settings.backupDays;
  $('home').hidden = true; $('backup').hidden = false;
}

// The share sheet needs to start straight from the tap, so nothing is awaited before it. A JSON file is tried first,
// then the same text as a plain-text file, then a plain download.
async function exportBackup() {
  const out = $('bk-msg1'), now = new Date(), name = backupName(now), n = count(deck.cards);
  const text = JSON.stringify(makeBackup(deck, settings.backupDays, now, { newPerDay: settings.newPerDay, retention: settings.retention, startAt: settings.startAt }));
  const file = navigator.canShare && ['application/json', 'text/plain'].map(type => new File([text], name, { type })).find(f => navigator.canShare({ files: [f] }));
  try {
    if (file) await navigator.share({ files: [file] });
    else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    settings = { ...settings, lastBackup: now.toISOString() };
    await saveSettings(db, settings);
  } catch (err) { return say(out, err.name === 'AbortError' ? 'Not saved. Nothing was changed.' : 'The backup could not be saved. Nothing was changed.', true); }
  showBackupInfo(); say(out, 'Backup of ' + n + ' cards shared. Make sure you chose Save to Files.');
}

// Reads and checks the file; if the phone has no progress it restores at once, otherwise it shows both sides and waits.
async function chooseBackup(file) {
  const out = $('bk-msg2'); pending = null; $('bk-confirm').hidden = true;
  say(out, 'Checking the file...');
  try {
    const b = readBackup(await file.text()), why = refusal(deck.cards, b.cards);
    if (why) throw new Error(why);
    if (!count(deck.cards)) return await restore(b);
    pending = b; say(out, '');
    $('cmp-b').textContent = 'Backup: ' + count(b.cards) + ' cards, newest review ' + when(newest(b.cards)) + '.';
    $('cmp-p').textContent = 'This phone: ' + count(deck.cards) + ' cards, newest review ' + when(newest(deck.cards)) + '.';
    $('bk-confirm').hidden = false;
  } catch (err) { say(out, /Nothing was changed/.test(err.message) ? err.message : 'Something went wrong. Nothing was changed.', true); }
}

// replaceDeck checks the rules again against what is really stored, so a stale screen cannot cause a bad restore.
async function restore(b) {
  try {
    await replaceDeck(db, b.cards, b.backupDays, new Date(), { newPerDay: b.newPerDay, retention: b.retention, startAt: b.startAt });
    deck = await loadDeck(db); useSettings(await loadSettings(db)); pending = null;
    const have = new Set(numbers), missing = Object.keys(deck.cards).filter(n => !have.has(+n)).length;
    showHome();
    say($('msg'), 'Restored ' + count(deck.cards) + ' cards.' + (missing === 1 ? ' 1 card has no sentence on this phone yet. Tap Import sentences to add it.' : missing ? ' ' + missing + ' cards have no sentence on this phone yet. Tap Import sentences to add them.' : ''));
  } catch (err) { say($('bk-msg2'), /Nothing was changed/.test(err.message) ? err.message : 'The restore failed. Nothing was changed.', true); }
}

$('to-backup').onclick = $('nudge-go').onclick = showBackup;
$('bk-back').onclick = showHome;
$('bk-export').onclick = exportBackup;
$('bk-pick').onclick = () => $('bk-file').click();
$('bk-file').onchange = e => { const file = e.target.files[0]; e.target.value = ''; if (file) chooseBackup(file); };
$('bk-yes').onclick = () => { $('bk-confirm').hidden = true; if (pending) restore(pending); };
$('bk-no').onclick = () => { pending = null; $('bk-confirm').hidden = true; say($('bk-msg2'), 'Cancelled. Nothing was changed.'); };
$('bk-days').onchange = async e => {
  const before = settings;
  settings = edited(settings, { backupDays: +e.target.value }, new Date());
  try { await saveSettings(db, settings); } catch { settings = before; e.target.value = before.backupDays; say($('bk-msg1'), 'The reminder setting could not be saved.', true); }
};

// ---------------------------------------------------------------- import

async function importFile(file) {
  say($('msg'), 'Checking the file...');
  let json;
  try { json = JSON.parse(await file.text()); }
  catch { throw new Error('This is not a valid sentence pack: the file could not be read. Nothing was changed.'); }
  const sentences = validatePack(json);                     // refuses anything wrong before anything is stored
  try { await savePack(db, sentences); }
  catch { throw new Error('The phone could not store the sentences, so nothing was changed. Free up some space and try again.'); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  await refresh();
  say($('msg'), 'Imported sentences ' + sentences[0].number + ' to ' + sentences[sentences.length - 1].number + '.');
}

$('pick').onclick = () => $('file').click();
$('file').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try { await importFile(file); }
  catch (err) { say($('msg'), /Nothing was changed/.test(err.message) ? err.message : 'Something went wrong. Nothing was changed.', true); }
};
$('study').onclick = async () => { $('home').hidden = true; $('review').hidden = false; await showCard(); };
$('back').onclick = () => { player.pause(); showHome(); if (graded) { graded = false; autoSync(); } };
$('reveal').onclick = reveal;
$('pe').onclick = () => play('en');
$('pv').onclick = () => play('vi');
$('undo').onclick = undo;
document.querySelectorAll('.grade').forEach(b => { b.onclick = () => grade(+b.dataset.g); });

// ---------------------------------------------------------------- daily plan and settings (ticket 05)

// Learn more: a few extra new sentences for today only. No card changes; only today's record is saved.
$('learn-more').onclick = async () => {
  if (busy) return;
  busy = true;
  try { const next = E.learnMore(deck, new Date()); await saveDeck(db, next); deck = next; showHome(); say($('msg'), MORE + ' extra new sentences added for today.'); }
  catch { say($('msg'), 'That could not be saved. Nothing was changed.', true); }
  finally { busy = false; }
};

function showSettings() {
  const started = count(deck.cards) > 0, p = E.plan(deck, numbers, new Date(), cfg());
  say($('st-msg'), '');
  $('st-new').value = settings.newPerDay; $('st-ret').value = settings.retention;
  $('st-start').hidden = started; $('st-at').value = settings.startAt ?? '';
  $('st-pos').textContent = started ? 'Your course started at sentence ' + p.start + '. It can only be set before your first review.'
    : 'Where the course begins for you. It can only be set before your first review. Until you set it, it begins at sentence 1.';
  $('home').hidden = true; $('settings').hidden = false;
}

// Settings are not progress, but a failed save still says so and puts the old value back.
async function saveSetting(patch, done, undoField) {
  const next = edited(settings, patch, new Date());
  try { await saveSettings(db, next); useSettings(next); say($('st-msg'), done); }
  catch { undoField(); say($('st-msg'), 'That could not be saved. Nothing was changed.', true); }
}
$('to-settings').onclick = showSettings;
$('st-back').onclick = showHome;
$('st-new').onchange = e => saveSetting({ newPerDay: +e.target.value }, 'Saved. ' + (+e.target.value ? 'Up to ' + e.target.value + ' new sentences a day.' : 'No new sentences, reviews only.'), () => { e.target.value = settings.newPerDay; });
$('st-ret').onchange = e => saveSetting({ retention: +e.target.value }, 'Saved. It applies to grades you give from now on.', () => { e.target.value = settings.retention; });
$('st-at-save').onclick = () => {
  const text = $('st-at').value.trim(), n = Number(text);
  if (count(deck.cards)) return say($('st-msg'), 'The starting sentence can only be set before your first review. Nothing was changed.', true);
  if (!/^\d+$/.test(text) || n < 1 || n > 3000) return say($('st-msg'), 'Type a whole number from 1 to 3000. Nothing was changed.', true);
  saveSetting({ startAt: n }, 'Saved. The course starts at sentence ' + n + '.' + (numbers.includes(n) ? '' : ' That sentence is not on this phone yet. Import its pack from Home.'), () => { $('st-at').value = settings.startAt ?? ''; });
};

// ---------------------------------------------------------------- read-along (ticket 04)
// Shows a sentence's Vietnamese text while its clip plays. It only reads sentences: nothing in this section
// touches the deck, so it cannot change any card's schedule (a test checks this section for that).
const GAP_MS = 1500;                                   // ponytail: fixed pause between repeats, not scaled to the clip length; scale it if long sentences feel rushed
const prefs = { loops: 3, speed: 1, showEn: true };    // kept while the app stays open, forgotten when it is closed
let along = null, run = 0, alUrl = null;               // run goes up on every step, replay and exit, so an older loop stops itself
const sleep = ms => new Promise(ok => setTimeout(ok, ms));
const setSpeed = () => { player.defaultPlaybackRate = player.playbackRate = prefs.speed; };
const showEnglish = () => { $('a-en').hidden = !prefs.showEn; $('a-en-toggle').textContent = prefs.showEn ? 'Hide English' : 'Show English'; };

// Plays the clip prefs.loops times. The first play starts straight from the tap (or from a step, as in review).
async function playLoops(my) {
  const out = $('a-msg');
  player.src = alUrl; setSpeed();                      // loading a clip resets the speed, so it is set after
  player.preservesPitch = player.webkitPreservesPitch = true;   // slower must not change the tones
  for (let k = 1; k <= prefs.loops; k++) {
    say(out, 'Play ' + k + ' of ' + prefs.loops);
    const end = new Promise(ok => { player.onended = player.onerror = ok; });
    try { await player.play(); } catch { if (my === run) say(out, 'Tap Play again to hear it.', true); return; }
    await end;
    if (my !== run) return;
    if (k < prefs.loops) { await sleep(GAP_MS); if (my !== run) return; }
  }
  say(out, along.i === along.set.length - 1 ? 'Last sentence of this set.' : 'Done. Tap Next, or Play again.');
}

async function alShow(i) {
  const my = ++run, n = along.set[i];
  player.pause(); if (alUrl) URL.revokeObjectURL(alUrl); alUrl = null;
  along.i = i;
  $('a-pos').textContent = (i + 1) + ' of ' + along.set.length;
  $('a-prev').disabled = i === 0; $('a-next').disabled = i === along.set.length - 1;
  $('a-num').textContent = 'Sentence ' + n; say($('a-msg'), '');
  let s = null;
  try { s = await getSentence(db, n); } catch { /* shown below */ }
  if (my !== run) return;
  $('a-vi').textContent = s ? s.vi_text : ''; $('a-en').textContent = s ? s.en_text : '';
  if (!s) return say($('a-msg'), 'Sentence ' + n + ' could not be read from this phone.', true);
  alUrl = URL.createObjectURL(new Blob([s.vi_audio], { type: 'audio/mp4' }));
  playLoops(my);
}

function leaveAlong() {
  ++run; player.pause(); player.onended = player.onerror = null;
  player.defaultPlaybackRate = player.playbackRate = 1;           // review must not inherit a slow speed
  if (alUrl) URL.revokeObjectURL(alUrl); alUrl = null;
  showHome();
}

$('to-along').onclick = () => {
  const set = E.readAlong(deck, numbers, new Date(), cfg());
  if (!set.length) return;
  along = { set, i: 0 };
  $('a-loops').value = prefs.loops; $('a-speed').value = prefs.speed; showEnglish();
  $('home').hidden = true; $('along').hidden = false;
  alShow(0);
};
$('a-back').onclick = leaveAlong;
$('a-prev').onclick = () => alShow(along.i - 1);
$('a-next').onclick = () => alShow(along.i + 1);
$('a-again').onclick = () => { if (alUrl) { const my = ++run; player.pause(); playLoops(my); } };
$('a-en-toggle').onclick = () => { prefs.showEn = !prefs.showEn; showEnglish(); };
$('a-loops').onchange = e => { prefs.loops = +e.target.value; };
$('a-speed').onchange = e => { prefs.speed = +e.target.value; setSpeed(); };
// ---------------------------------------------------------------- end of read-along

// ---------------------------------------------------------------- hands-free (ticket 06)
// Builds one session audio file. It only reads cards and sentences: nothing in this section touches the deck, so it
// cannot change any card's schedule or today's allowance (a test checks this section for that).
const HF_KEY = 'vi-trainer-session';                // length and pause choice, kept on this phone only (not in the backup)
let hf = { busy: false, file: null, weak: 0 }, hfCtx = null;
const hfPrefs = () => { try { return cleanPrefs(JSON.parse(localStorage.getItem(HF_KEY))); } catch { return cleanPrefs(null); } };
const hfChosen = () => cleanPrefs({ minutes: +$('hf-min').value, scale: +$('hf-pause').value });
const hfBusy = on => { hf.busy = on; $('hf-today').disabled = $('hf-tomorrow').disabled = $('hf-back').disabled = on; $('hf-weak').disabled = on || !hf.weak; };
// Weak spots button: how many sentences were graded Again or Hard today (and are on this phone), or a plain "none".
const hfWeakShow = () => {
  hf.weak = E.weak(deck, numbers, new Date()).length;
  $('hf-weak').textContent = hf.weak ? 'Weak spots (' + hf.weak + ' ' + (hf.weak === 1 ? 'sentence' : 'sentences') + ')' : 'No weak spots today';
  $('hf-weak').disabled = hf.busy || !hf.weak;
};
const hfReset = () => { hf.file = null; $('hf-done').hidden = true; say($('hf-msg'), ''); say($('hf-msg2'), ''); };

// A clip becomes 16-bit samples at the session's rate (decodeAudioData converts to the context's rate).
async function hfDecode(bytes) {
  hfCtx = hfCtx || new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, RATE);
  return toInt16((await hfCtx.decodeAudioData(bytes.slice(0))).getChannelData(0));    // slice: decoding empties the copy it is given
}

async function hfBuild(tomorrow, weakOnly = false) {
  if (hf.busy) return;
  hfReset(); hfBusy(true);
  const out = $('hf-msg'), t0 = Date.now(), { minutes: chosen, scale } = hfChosen(), minutes = weakOnly ? WEAK_MINUTES : chosen, now = tomorrow ? nextDay(new Date()) : new Date();
  try {
    const q = weakOnly ? { missing: [] } : E.queue(deck, numbers, now, cfg()), clips = new Map(), items = [], skipped = [...q.missing];
    const order = weakOnly ? E.weak(deck, numbers, now).map(n => ({ n, kind: 'review' })) : mix(q);       // weak spots: each once, Again first
    if (!order.length) return say(out, weakOnly ? 'No sentence was graded Again or Hard today, so there is nothing to play.' : tomorrow ? 'Nothing is planned for tomorrow yet.' : 'Nothing to play today: nothing is due and today\'s new sentences are done. Try Build for tomorrow, or Learn more on Home.');
    // Prepare sentences in order until there are enough to fill the length; the planner then picks what fits.
    let sum = 0;
    for (const o of order) {
      if (sum >= minutes * 75) break;                // enough prepared (a quarter more than the length, so the planner has choices)
      say(out, 'Preparing sentences: ' + items.length + ' ready...');
      try {
        const s = await getSentence(db, o.n), c = { en: await hfDecode(s.en_audio), vi: await hfDecode(s.vi_audio) };
        if (!c.en.length || !c.vi.length) throw new Error('empty clip');
        const it = { ...o, en: c.en.length / RATE, vi: c.vi.length / RATE };
        clips.set(o.n, c); items.push(it); sum += cost(it, scale);
      } catch { skipped.push(o.n); }
    }
    const plan = planSession(items, minutes, scale);
    if (!plan.plays.length) return say(out, 'No sentence could be prepared on this phone, so no file was made. Nothing was changed.', true);
    say(out, 'Joining the sounds...');
    await sleep(30);                                 // lets the message show before the joining starts
    const wav = stitch(plan.plays, n => clips.get(n), scale, RATE);
    hf.file = new File([wav], sessionName(now, plan.seconds, weakOnly ? 'weak' : 'session'), { type: 'audio/wav' });
    const sec = Math.round(plan.seconds), news = new Set(plan.plays.filter(p => p.kind === 'new').map(p => p.n)).size, count = new Set(plan.plays.map(p => p.n)).size;
    $('hf-sum').textContent = Math.floor(sec / 60) + ' min ' + (sec % 60) + ' s, ' + count + ' sentences' + (weakOnly ? '' : ' (' + news + ' new)') + ', '
      + (wav.byteLength / 1e6).toFixed(1) + ' MB. Built in ' + Math.round((Date.now() - t0) / 1000) + ' s.'
      + (weakOnly ? (count < order.length ? ' ' + count + ' of your ' + order.length + ' weak sentences fit in ' + minutes + ' min, Again ones first.' : ' All of today\'s weak sentences.')
        : plan.seconds < minutes * 60 - 60 ? ' Shorter than ' + minutes + ' min because that is all there is to play.' : '');
    $('hf-skip').textContent = skipped.length ? 'Left out because the sentence is not on this phone or could not be read: ' + skipped.slice(0, 10).join(', ') + (skipped.length > 10 ? ' and ' + (skipped.length - 10) + ' more' : '') + '.' : '';
    $('hf-skip').hidden = !skipped.length; $('hf-done').hidden = false; say(out, '');
  } catch { say(out, 'The session could not be built on this phone. Nothing was changed.', true); }
  finally { hfBusy(false); }
}

// The share sheet has to start straight from the tap, so nothing is awaited before it. If it cannot take the file,
// the file is offered as a download instead.
$('hf-save').onclick = async () => {
  const f = hf.file, out = $('hf-msg2');
  if (!f) return;
  try {
    if (!(navigator.canShare && navigator.canShare({ files: [f] }))) throw new Error('no share');
    await navigator.share({ files: [f] });
    say(out, 'Shared. Make sure you chose Save to Files, then play the file from the Files app.');
  } catch (err) {
    if (err.name === 'AbortError') return say(out, 'Not saved.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f); a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    say(out, 'The share sheet could not take the file, so a download was started instead. Look for ' + f.name + ' in Downloads or Files.');
  }
};

$('to-hf').onclick = () => {
  const p = hfPrefs();
  $('hf-min').value = p.minutes; $('hf-pause').value = p.scale; hfReset(); hfWeakShow();
  $('home').hidden = true; $('hf').hidden = false;
};
$('hf-back').onclick = () => { hfReset(); showHome(); };
$('hf-min').onchange = $('hf-pause').onchange = () => { try { localStorage.setItem(HF_KEY, JSON.stringify(hfChosen())); } catch { /* the choice just is not remembered */ } };
$('hf-today').onclick = () => hfBuild(false);
$('hf-tomorrow').onclick = () => hfBuild(true);
$('hf-weak').onclick = () => hfBuild(false, true);
// ---------------------------------------------------------------- end of hands-free

// ---------------------------------------------------------------- vault (ticket 10)
// The vault is the only part of the app that uses the network. Nothing in this section writes cards or sentences itself:
// progress changes only through syncNow and restoreVersion, sentences only through downloadPacks (a test checks this).
let vault = null, vfiles = [], vlist = [], syncing = false, downloading = false, graded = false, syncInfo = null, syncNote = '', asking = null, pendingRestore = null;
const MB = b => (b / 1048576).toFixed(1) + ' MB';
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const vmsg = (el, e) => say(el, e instanceof VaultError || /Nothing was changed/.test(e.message) ? e.message : 'Something went wrong. Nothing was changed.', true);

function showAsk() {
  $('vt-ask').hidden = !asking;
  if (!asking) return;
  const cards = asking.filter(q => q.kind === 'card').map(q => q.number), sets = asking.some(q => q.kind === 'settings');
  $('vt-ask-text').textContent = (cards.length ? 'For ' + plural(cards.length, 'sentence') + ' (' + cards.slice(0, 5).join(', ') + (cards.length > 5 ? ', ...' : '') + ') this phone and the vault hold different results for the same review. ' : '')
    + (sets ? 'Your settings differ and neither is newer. ' : '') + 'Nothing has been changed. Choose which side to keep for these.';
}

function showVault() {
  $('vt-state').textContent = vault ? 'Connected to your private vault.' : 'Not connected. Paste the vault token below.';
  $('vt-token-box').hidden = !!vault; $('vt-forget').hidden = !vault;
  $('vt-sync').disabled = !vault || syncing; $('vt-check').disabled = $('vt-ver-show').disabled = !vault;
  $('vt-sync-info').textContent = !vault ? 'Connect first.' : (syncInfo ? 'Last synced ' + when(syncInfo.lastSync) + '. Vault revision ' + syncInfo.revision + '. ' : 'Not synced yet. ') + 'This phone has ' + plural(count(deck.cards), 'card') + '.';
  showAsk();
  $('home').hidden = true; $('vault').hidden = false;
}

async function reloadAfterSync() {
  deck = await loadDeck(db); useSettings(await loadSettings(db)); syncInfo = await loadSync(db); numbers = await allNumbers(db);
  fillHome(); if (!$('vault').hidden) showVault();
}

const syncText = r => r.ahead === 'same' ? 'Already in sync.'
  : r.ahead === 'phone' ? 'Synced. Your changes were sent to the vault.'
  : r.ahead === 'vault' ? 'Synced. ' + (r.changed ? plural(r.changed, 'card') + ' updated from the vault.' : 'Settings updated from the vault.')
  : 'Synced both ways. ' + (r.changed ? plural(r.changed, 'card') + ' updated from the vault, and ' : '') + 'your changes were sent.';

// quiet = started by the app (on opening, or after a study session): it never blocks studying and only speaks if something happened.
async function doSync(prefer = null, quiet = false) {
  if (syncing || !vault) return;
  if (navigator.onLine === false) { if (!quiet) say($('vt-msg1'), 'This phone is offline. Studying works offline. Sync when you are back online.', true); return; }
  syncing = true; $('vt-sync').disabled = true;
  if (!quiet) say($('vt-msg1'), 'Syncing...');
  try {
    const r = await syncNow(db, vault, new Date(), prefer);
    if (r.ask) { asking = r.ask; syncNote = 'Vault: sync needs your decision. Open Vault.'; say($('vt-msg1'), 'This phone and the vault disagree. Nothing was changed. Choose below.', true); }
    else {
      asking = null; syncNote = ''; await reloadAfterSync();
      say($('vt-msg1'), syncText(r)); if (quiet && r.pulled) say($('msg'), syncText(r));
    }
  } catch (e) { syncNote = 'Vault: the last sync did not finish. Studying works offline.'; vmsg($('vt-msg1'), e); }
  finally { syncing = false; $('vt-sync').disabled = !vault; fillHome(); showAsk(); }
}
const autoSync = () => doSync(null, true);

$('to-vault').onclick = showVault;
$('vt-back').onclick = showHome;
$('vt-sync').onclick = () => doSync();
$('vt-keep-phone').onclick = () => { asking = null; showAsk(); doSync('phone'); };
$('vt-keep-vault').onclick = () => { asking = null; showAsk(); doSync('vault'); };
$('vt-ask-no').onclick = () => { asking = null; showAsk(); say($('vt-msg1'), 'Nothing was changed. Sync again when you want to decide.'); };

$('vt-connect').onclick = async () => {
  const t = $('vt-token').value.trim(), out = $('vt-msg0');
  if (t.startsWith('ghp_')) return say(out, 'That is a classic token, which can reach all your repositories. Make a fine-grained token for the vault only. Nothing was saved.', true);
  if (!t.startsWith('github_pat_') || t.length < 40 || /\s/.test(t)) return say(out, 'That does not look like the vault token (one line that starts with github_pat_). Nothing was saved.', true);
  say(out, 'Checking...');
  try { await createVault(t).check(); await saveToken(db, t); } catch (e) { return vmsg(out, e); }
  $('vt-token').value = ''; vault = createVault(t); showVault(); fillHome(); say(out, 'Connected.'); doSync();
};
$('vt-forget').onclick = async () => {
  try { await saveToken(db, null); } catch { return say($('vt-msg0'), 'The token could not be removed. Nothing was changed.', true); }
  vault = null; vfiles = []; vlist = []; asking = null; syncNote = ''; pendingRestore = null; $('vt-levels').hidden = $('vt-ver-box').hidden = $('vt-rest').hidden = true;
  showVault(); fillHome(); say($('vt-msg0'), 'The token was removed from this phone.');
};

// ---- sentences
const onPhone = f => { const b = (f.level - 1) * 1000 + (f.track - 1) * 50, have = new Set(numbers); for (let i = 1; i <= 50; i++) if (!have.has(b + i)) return false; return true; };
function renderPacks() {
  $('vt-levels').hidden = !vfiles.length;
  for (const lv of [1, 2, 3]) {
    const fs = vfiles.filter(f => f.level === lv), here = fs.filter(onPhone).length, b = $('vt-d' + lv);
    b.hidden = !fs.length;
    b.textContent = 'Download Fluency ' + lv + ' (' + plural(fs.length, 'file') + ', ' + MB(fs.reduce((s, f) => s + f.size, 0)) + (here ? ', ' + here + ' already here' : '') + ')';
  }
  $('vt-one').replaceChildren(...vfiles.map(f => { const o = document.createElement('option'); o.value = f.name; o.textContent = 'Fluency ' + f.level + ', track ' + f.track + ' (' + MB(f.size) + (onPhone(f) ? ', on this phone' : '') + ')'; return o; }));
  $('vt-packs-info').textContent = plural(vfiles.length, 'file') + ' in the vault, ' + MB(vfiles.reduce((s, f) => s + f.size, 0)) + ' in all. Sentences on this phone: ' + numbers.length + '.';
}
$('vt-check').onclick = async () => {
  const out = $('vt-msg2'); say(out, 'Checking the vault...');
  try { vfiles = await vault.listPack(); } catch (e) { return vmsg(out, e); }
  renderPacks(); say(out, vfiles.length ? '' : 'The vault has no sentence files yet. Upload them from your Mac first (see the Vault guide).');
};
async function download(files) {
  if (!files.length || downloading) return;
  downloading = true; const out = $('vt-msg2'), buttons = [...document.querySelectorAll('#vt-levels button')];
  buttons.forEach(b => { b.disabled = true; }); say(out, '');
  try {
    const r = await downloadPacks(db, vault, files, (i, n, name) => { $('vt-prog').textContent = 'Downloading ' + i + ' of ' + n + ': ' + name; });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    numbers = await allNumbers(db); fillHome(); renderPacks();
    const bad = r.failed.length;
    say(out, 'Downloaded ' + r.done.length + ' of ' + files.length + ' files. Sentences on this phone: ' + numbers.length + '.'
      + (bad ? ' Not stored: ' + r.failed.slice(0, 4).map(f => f.name + ' (' + f.why.replace(' Nothing was changed.', '') + ')').join('; ') + (bad > 4 ? '; and ' + (bad - 4) + ' more' : '') + '.' : ''), !!bad);
    if (r.stopped) say(out, out.textContent + ' ' + r.stopped.message, true);
  } catch (e) { vmsg(out, e); }
  finally { $('vt-prog').textContent = ''; buttons.forEach(b => { b.disabled = false; }); downloading = false; }
}
for (const lv of [1, 2, 3]) $('vt-d' + lv).onclick = () => download(vfiles.filter(f => f.level === lv));
$('vt-d-one').onclick = () => download(vfiles.filter(f => f.name === $('vt-one').value));

// ---- earlier versions
$('vt-ver-show').onclick = async () => {
  const out = $('vt-msg3'); say(out, 'Loading...'); $('vt-rest').hidden = true; pendingRestore = null;
  try { vlist = await versions(vault); } catch (e) { return vmsg(out, e); }
  $('vt-ver').replaceChildren(...vlist.map((v, i) => { const o = document.createElement('option'); o.textContent = when(v.date) + (i === 0 ? ' (latest)' : ''); return o; }));
  $('vt-ver-box').hidden = !vlist.length; say(out, vlist.length ? '' : 'There are no earlier versions yet.');
};
$('vt-ver-look').onclick = async () => {
  const out = $('vt-msg3'), v = vlist[$('vt-ver').selectedIndex]; if (!v) return;
  say(out, 'Loading...'); pendingRestore = null; $('vt-rest').hidden = true;
  try {
    const p = await previewVersion(vault, v.sha);
    pendingRestore = v; say(out, '');
    $('vt-rest-v').textContent = 'That version: ' + plural(p.count, 'card') + ', newest review ' + (p.newest ? when(p.newest) : 'none') + ', vault revision ' + p.revision + '.';
    $('vt-rest-p').textContent = 'This phone: ' + plural(count(deck.cards), 'card') + ', newest review ' + (newest(deck.cards) ? when(newest(deck.cards)) : 'none') + '.';
    $('vt-rest').hidden = false;
  } catch (e) { vmsg(out, e); }
};
$('vt-rest-no').onclick = () => { pendingRestore = null; $('vt-rest').hidden = true; say($('vt-msg3'), 'Cancelled. Nothing was changed.'); };
$('vt-rest-yes').onclick = async () => {
  if (!pendingRestore || syncing) return;
  const v = pendingRestore, out = $('vt-msg3'); pendingRestore = null; $('vt-rest').hidden = true; syncing = true; say(out, 'Restoring...');
  try {
    const r = await restoreVersion(db, vault, v.sha, new Date());
    asking = null; syncNote = ''; await reloadAfterSync();
    say(out, 'Restored: ' + plural(r.count, 'card') + ', vault revision ' + r.revision + '. The progress from before is still in the vault history.');
  } catch (e) { vmsg(out, e); }
  finally { syncing = false; $('vt-sync').disabled = !vault; fillHome(); }
};
// ---------------------------------------------------------------- end of vault

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  try {
    db = await openDb(); deck = await loadDeck(db);
    const s0 = await loadSettings(db), s1 = stamp(s0, new Date());       // settings changed before sync existed get their time once
    if (s1 !== s0) { try { await saveSettings(db, s1); } catch { /* tried again next time */ } }
    useSettings(s1); syncInfo = await loadSync(db).catch(() => null);
    const token = await loadToken(db).catch(() => null); vault = token ? createVault(token) : null;
    await refresh(); autoSync();
  }
  catch (err) {
    // If progress cannot be read the app stops, so it can never start from empty and save over it.
    $('status').textContent = ''; $('study').disabled = $('pick').disabled = $('to-backup').disabled = $('to-settings').disabled = true;
    say($('msg'), /progress/.test(err.message) ? 'Your saved progress could not be read, so the app has stopped to protect it. Nothing was changed. Close the app and open it again.'
      : 'This phone would not open the app storage. Close the app and open it again.', true);
  }
})();

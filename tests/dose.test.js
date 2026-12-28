// Dose safety tests. Run with: node --test tests/dose.test.js
// Loads the real script from index.html with a minimal stand-in for the page,
// then checks what the user would see. No packages needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function loadApp({ search = '', edit = s => s } = {}) {
  const els = {};
  const element = () => ({
    value: '', textContent: '', innerHTML: '', className: '', style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild(o) { if (!this.value) this.value = o.value; },
  });
  // Real ids and starting values from the page
  for (const [tag, id] of HTML.matchAll(/<\w+[^>]*\bid="([^"$]+)"[^>]*>/g)) {
    els[id] = element();
    els[id].value = (tag.match(/\bvalue="([^"]*)"/) || [, ''])[1];
  }
  for (const [, id, body] of HTML.matchAll(/<select id="(gir-[^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    els[id].value = body.match(/value="(\d+)" selected/)[1];
  }
  els.fcat.appendChild = () => {}; // starts on "All categories", like the real page
  const document = {
    documentElement: { outerHTML: '', hasAttribute: () => false },
    getElementById: id => els[id] || assert.fail(`page has no element "${id}"`),
    createElement: element, querySelectorAll: () => [], addEventListener() {},
  };
  const script = HTML.match(/<script>([\s\S]*)<\/script>/)[1];
  const app = vm.runInNewContext(
    edit(script) + '\n;({FORMULARY,VERIFIED,DRUGS,S,coreCalc,calc,calcGIR,recalcAll,loadDrug,setVial,setVialCustom,setMode,onDoseInput})',
    { document, location: { search }, setTimeout, URL, Blob });
  app.html = id => els[id].innerHTML;
  app.shown = id => els[id].style.display !== 'none';
  const text = id => els[id].textContent;
  return {
    ...app, text,
    set(id, v) { els[id].value = String(v); },
    weight(w) { els.wt.value = String(w); app.recalcAll(); },
    drug(tab, name) { els['drug-' + tab].value = name; app.loadDrug(tab); },
    dose(tab, v) { els['dinp-' + tab].value = String(v); app.onDoseInput(tab); },
    custom(tab, vol, rate) {
      els['cvol-' + tab].value = String(vol); els['crate-' + tab].value = String(rate);
      app.setMode(tab, 'custom');
    },
    gir(o) { for (const k in o) els['gir-' + k].value = String(o[k]); app.calcGIR(); },
    noRecipe(tab) {
      assert.equal(text('r-drug-' + tab), '—');
      assert.equal(text('r-ns-' + tab), '—');
      assert.equal(text('cdose-' + tab), '—');
      assert.doesNotMatch(text('pump-' + tab), /mL\/hr/);
    },
  };
}

// Written out by hand, separately from the app: [dose unit, vial unit,
// vial units per dose unit]. A new drug must be added here to pass.
const UNITS = {
  'Adrenaline':          ['mcg/kg/min', 'mg', 0.001],
  'Noradrenaline':       ['mcg/kg/min', 'mg', 0.001],
  'Dopamine':            ['mcg/kg/min', 'mg', 0.001],
  'Dobutamine':          ['mcg/kg/min', 'mg', 0.001],
  'Milrinone':           ['mcg/kg/min', 'mg', 0.001],
  'PGE1 (Alprostadil)':  ['mcg/kg/min', 'mcg', 1],
  'Fentanyl':            ['mcg/kg/hr', 'mcg', 1],
  'Midazolam':           ['mg/kg/hr', 'mg', 1],
  'Ketamine':            ['mg/kg/hr', 'mg', 1],
  'Furosemide':          ['mg/kg/hr', 'mg', 1],
  'Sildenafil':          ['mg/kg/hr', 'mg', 1],
  'Labetalol':           ['mg/kg/hr', 'mg', 1],
  'Insulin (Regular)':   ['units/kg/hr', 'units', 1],
};
const SYRINGES = [['nicu', 12, 1], ['picu', 50, 2]];

test('every infusion drug has its units listed in this test', () => {
  const { DRUGS } = loadApp();
  assert.deepEqual(Object.keys(DRUGS).sort(), Object.keys(UNITS).sort());
  for (const [name, [doseUnit, vialUnit]] of Object.entries(UNITS)) {
    assert.equal(DRUGS[name].unit, doseUnit, name);
    assert.equal(DRUGS[name].prepUnit, vialUnit, name);
  }
});

test('every recipe delivers the prescribed dose', () => {
  const { DRUGS, coreCalc } = loadApp();
  for (const [name, d] of Object.entries(DRUGS)) {
    const [doseUnit, , factor] = UNITS[name];
    const minutes = doseUnit.endsWith('/min') ? 60 : 1;
    for (const [, size, rate] of SYRINGES)
      for (const w of [0.5, 1, 3, 10, 20, 50])
        for (const { v: conc } of d.vials)
          for (const dose of [d.doseMin, d.doseDef, d.doseMax]) {
            const r = coreCalc(d, dose, w, conc, size, rate);
            const delivered = r.drugVol * conc / size * r.rate / w / minutes / factor;
            const label = `${name} ${dose} ${doseUnit}, ${w} kg, ${conc}/mL, ${size} mL`;
            assert.ok(Math.abs(delivered / dose - 1) < 1e-6, `${label}: delivers ${delivered}`);
            assert.ok(Math.abs(r.drugVol + r.nsVol - size) < 1e-6, `${label}: wrong total volume`);
          }
  }
});

// Worked by hand: dose x weight x (60 if per min) x syringe / rate / vial strength
const WORKED = [
  // tab, drug, vial, kg, dose, drug volume, amount
  ['nicu', 'PGE1 (Alprostadil)', 500, 3, 0.05, '0.22 mL', '(108.0 mcg total)'],
  ['nicu', 'PGE1 (Alprostadil)', 10, 3, 0.05, '10.80 mL', '(108.0 mcg total)'],
  ['picu', 'PGE1 (Alprostadil)', 500, 4, 0.1, '1.20 mL', '(600.0 mcg total)'],
  ['nicu', 'Adrenaline', 1, 3, 0.1, '0.22 mL', '(0.22 mg total)'],
  ['picu', 'Noradrenaline', 2, 10, 0.1, '0.75 mL', '(1.50 mg total)'],
  ['nicu', 'Dopamine', 40, 2, 10, '0.36 mL', '(14.40 mg total)'],
  ['picu', 'Milrinone', 1, 10, 0.5, '7.50 mL', '(7.50 mg total)'],
  ['nicu', 'Fentanyl', 50, 3, 1, '0.72 mL', '(36.0 mcg total)'],
  ['picu', 'Midazolam', 5, 20, 0.1, '10.00 mL', '(50.00 mg total)'],
  ['picu', 'Insulin (Regular)', 1, 20, 0.1, '50.00 mL', '(50.00 units total)'],
];
for (const [tab, drug, vial, kg, dose, volume, amount] of WORKED) {
  test(`shows ${volume} for ${drug} ${dose}, ${kg} kg, ${vial}/mL (${tab})`, () => {
    const a = loadApp();
    a.weight(kg); a.drug(tab, drug); a.setVial(tab, vial); a.dose(tab, dose);
    assert.equal(a.text('r-drug-' + tab), volume);
    assert.equal(a.text('r-mg-' + tab), amount);
  });
}

test('undiluted drug is run at the rate that gives the dose', () => {
  const a = loadApp(); // 0.1 mg/kg/hr x 50 kg = 5 mg/hr = 5 mL/hr of 1 mg/mL
  a.weight(50); a.drug('picu', 'Midazolam'); a.setVial('picu', 1); a.dose('picu', 0.1);
  assert.match(a.text('pump-picu'), /UNDILUTED — Run at 5\.00 mL\/hr/);
});

test('Custom mode reports the delivered dose', () => {
  const a = loadApp();
  a.weight(3); a.drug('nicu', 'PGE1 (Alprostadil)'); a.custom('nicu', 0.216, 1);
  assert.equal(a.text('cdose-nicu'), '0.0500');
  assert.equal(a.text('warn-nicu'), '');
  a.drug('nicu', 'Adrenaline'); a.custom('nicu', 0.216, 1);
  assert.equal(a.text('cdose-nicu'), '0.1000');
});

test('Custom mode warns outside the range and refuses an overfilled syringe', () => {
  const a = loadApp();
  a.weight(3); a.drug('nicu', 'Adrenaline');
  a.custom('nicu', 12, 5); assert.match(a.text('warn-nicu'), /ABOVE/);
  a.custom('nicu', 0.01, 1); assert.match(a.text('warn-nicu'), /BELOW/);
  for (const [vol, rate] of [[20, 1], [0, 1], [-1, 1], [1, 0]]) {
    a.custom('nicu', vol, rate); a.noRecipe('nicu');
  }
});

test('no recipe without a plausible weight', () => {
  const a = loadApp();
  a.noRecipe('nicu'); a.noRecipe('picu'); // weight starts blank
  for (const w of ['', 0, -3, 0.01, 1200]) { a.weight(w); a.noRecipe('nicu'); a.noRecipe('picu'); }
  a.weight(12);
  assert.match(a.text('warn-nicu'), /unusually heavy/);
  assert.equal(a.text('warn-picu'), '');
});

test('out-of-range doses are refused and valid doses shown unrounded', () => {
  const a = loadApp();
  a.weight(3); a.drug('nicu', 'Adrenaline');
  for (const v of [5, 0.001, '']) { a.dose('nicu', v); a.noRecipe('nicu'); }
  a.dose('nicu', 0.025); assert.equal(a.text('dbig-nicu'), '0.025');
  a.drug('nicu', 'Dopamine'); a.dose('nicu', 7.5);
  assert.equal(a.text('dbig-nicu'), '7.5');
});

test('clearing a custom vial strength never keeps the old one', () => {
  const a = loadApp();
  a.weight(3); a.drug('nicu', 'Dopamine'); a.setVialCustom('nicu', '20'); // 5 mcg/kg/min = 10.8 mg
  assert.equal(a.text('r-drug-nicu'), '0.54 mL');
  a.setVialCustom('nicu', ''); a.noRecipe('nicu');
});

test('warns when the drug volume is too small to measure', () => {
  const a = loadApp();
  a.weight(1); a.drug('nicu', 'Insulin (Regular)'); a.setVial('nicu', 40);
  assert.equal(a.text('r-drug-nicu'), '0.015 mL');
  assert.match(a.text('warn-nicu'), /too small/);
});

test('GIR mix and advice', () => {
  const a = loadApp();
  a.weight(3); // 6 mg/kg/min at 10 mL/hr needs 10.8%: 2.7 mL D25 + 47.3 mL D10
  a.gir({ tgt: 6, total: 240, extra: 0 });
  assert.equal(a.text('gir-rate'), '10.0');
  assert.equal(a.text('gir-reqconc'), '10.8');
  assert.equal(a.text('gir-hvol'), '2.7 mL');
  assert.equal(a.text('gir-lvol'), '47.3 mL');
  a.gir({ tgt: 4 }); // needs 7.2%, weaker than D10
  assert.equal(a.text('gir-hvol'), 'ERR');
  assert.match(a.text('gir-err'), /weaker base fluid, reduce flow rate, or raise GIR/);
  a.gir({ tgt: 20 }); // needs 36%, stronger than D25
  assert.equal(a.text('gir-hvol'), 'ERR');
  assert.match(a.text('gir-err'), /increase flow rate, or reduce GIR/);
  a.gir({ tgt: 6, extra: -100 });
  assert.match(a.text('gir-err'), /cannot be negative/);
});

test('unverified formulary drugs are never shown to users', () => {
  const a = loadApp();
  for (const d of a.FORMULARY) {
    if (!a.VERIFIED[d[0]]) assert.ok(!a.html('flist').includes(`. ${d[0]}</span>`), d[0]);
  }
  assert.ok(!a.html('flist').includes('NOT VERIFIED'));
  assert.equal(a.shown('tabbtn-formulary'), Object.keys(a.VERIFIED).length > 0);
});

test('the review copy labels every unverified drug', () => {
  const a = loadApp({ search: '?draft' });
  const unverified = a.FORMULARY.filter(d => !a.VERIFIED[d[0]]).length;
  assert.equal(a.html('flist').split('NOT VERIFIED').length - 1, unverified);
  assert.equal(a.shown('frm-warn'), unverified > 0);
});

test('approving one drug shows only that drug, with its source', () => {
  const a = loadApp({ edit: s => s.replace('const VERIFIED={',
    'const VERIFIED={"Ranitidine":{source:"Test book p1",reviewer:"Tester",date:"2026-01-01"},') });
  assert.ok(a.shown('tabbtn-formulary'));
  assert.match(a.html('flist'), /Ranitidine<[\s\S]*Test book p1/);
  const hidden = a.FORMULARY.map(d => d[0]).filter(n => !a.VERIFIED[n]);
  assert.ok(hidden.length > 0);
  const shown = [...a.html('flist').matchAll(/<span>\d+\. ([^<]*)<\/span>/g)].map(m => m[1]);
  assert.equal(shown.length, Object.keys(a.VERIFIED).length);
  for (const n of hidden) assert.ok(!shown.includes(n), `${n} is not approved but is shown`);
});

test('formulary entries are complete and approvals name a source', () => {
  const { FORMULARY, VERIFIED } = loadApp();
  const names = FORMULARY.map(d => d[0]);
  assert.equal(new Set(names).size, names.length, 'duplicate drug');
  for (const d of FORMULARY) {
    assert.ok(d.length === 10 && d.every(x => x.trim()), d[0]);
    // a book page for every dose, or a plain statement that none was found
    assert.ok(/ed\. (p\d|card)|^NTEP/.test(d[7] + d[8]) || d[9].startsWith('DOSE NEEDED'), `${d[0]} has no source page`);
  }
  for (const [name, v] of Object.entries(VERIFIED)) {
    assert.ok(names.includes(name), `${name} is not in the formulary`);
    assert.ok(v.source && v.reviewer, `${name} needs a source and reviewer`);
    assert.match(v.date, /^\d{4}-\d{2}-\d{2}$/, name);
  }
});

test('Drug Ref dose limits match Harriet Lane', () => {
  assert.ok(HTML.includes('0.15 mg/kg (min 2.5 mg, max 5 mg) q20 min'), 'salbutamol nebuliser limits');
  assert.ok(HTML.includes('NEWBORN 2 mg/kg; infant/child 6 mg/kg'), 'furosemide IV limits');
  assert.ok(HTML.includes('["IV bolus max: NEWBORN","2 mg/kg"]'), 'furosemide calculator card');
});

test('vancomycin and meropenem use the lower Meharban Singh dose in both tabs', () => {
  const { FORMULARY } = loadApp();
  const row = n => FORMULARY.find(d => d[0] === n);
  assert.match(row('Vancomycin')[4], /40 mg\/kg\/day div q6h .*CNS 60 mg\/kg\/day/);
  assert.match(row('Meropenem')[3], /Sepsis: 20 mg\/kg q12h/);
  assert.match(row('Meropenem')[4], /20 mg\/kg q8h; meningitis 40 mg\/kg q8h/);
  assert.ok(HTML.includes('<b>Children:</b> 40 mg/kg/day div q6h IV (10 mg/kg/dose)'));
  assert.ok(HTML.includes('<b>Neonatal sepsis:</b> 20 mg/kg q12h IV'));
});

test('emergency doses the reviewer chose are the ones shown', () => {
  const { FORMULARY, VERIFIED } = loadApp();
  const row = n => FORMULARY.find(d => d[0] === n);
  assert.equal(Object.keys(VERIFIED).length, 154);
  assert.match(row('Dextrose 10% (bolus)')[3], /^IV 2 mL\/kg of 10% dextrose/);
  assert.match(row('Rocuronium')[4], /Infant IV 0\.5 mg\/kg\. 3 mo–14 y: 0\.6 mg\/kg/);
  assert.match(row('Adrenaline (cardiac arrest)')[4], /IV\/IO 0\.01 mg\/kg \(0\.1 mL\/kg of 0\.1 mg\/mL\)/);
  assert.match(row('Morphine')[4], />6 mo: IV 0\.05–0\.1 mg\/kg q2–4h/);
  assert.ok(HTML.includes('<b>IV bolus, over 6 mo:</b> 0.05–0.1 mg/kg q2–4h'));
  assert.match(row('Salbutamol (nebulised)')[5], /continuous 15 mg\/h$/);
  assert.ok(HTML.includes('0.5 mg/kg/hr (max 15 mg/hr)'));
  assert.equal(row('Dopamine (infusion)')[5], '20 micrograms/kg/min');
  assert.match(row('Vasopressin (infusion)')[4], /0\.00017–0\.002 units\/kg\/min/);
  assert.ok(HTML.includes('Naloxone: full reversal 0.1 mg/kg (max 2 mg)'));
});

test('infection and seizure cards keep the reviewed doses and warnings', () => {
  const { FORMULARY } = loadApp();
  const row = n => FORMULARY.find(d => d[0] === n);
  assert.match(row('Diazepam')[4], /IV 0\.2–0\.5 mg\/kg\/dose, start at 0\.2 mg\/kg/);
  assert.match(row('Diazepam')[5], /<5 y 5 mg, ≥5 y 10 mg/);
  assert.match(row('Aciclovir')[3], /≥34 wk PMA 20 mg\/kg q8h/);
  for (const n of ['Fluconazole', 'Cefepime', 'Linezolid', 'Metronidazole', 'Levofloxacin', 'Ciprofloxacin', 'Sodium Valproate', 'Colistin (colistimethate)'])
    assert.match(row(n)[6], /may undertreat/, n);
  assert.match(HTML, /name:"Ampicillin",dose:"[^"]*<\/span> 100 mg\/kg q8h<br>[^"]*<\/span> 75 mg\/kg q6h<br>/);
});

test('ward and outpatient cards keep the reviewed doses', () => {
  const { FORMULARY, VERIFIED } = loadApp();
  const row = n => FORMULARY.find(d => d[0] === n);
  assert.match(row('Artesunate')[4], /<20 kg 3 mg\/kg\/dose; ≥20 kg 2\.4 mg\/kg\/dose/);
  assert.match(row('Domperidone')[4], /0\.25 mg\/kg\/dose up to 3 times a day/);
  assert.equal(row('Domperidone')[5], '30 mg/day');
  assert.match(row('Dexamethasone')[4], /Hib meningitis: 0\.15 mg\/kg q6h × 2 d/);
  assert.ok(HTML.includes('[Bacterial Meningitis]</span> 0.15 mg/kg q6h × 2 days'));
  assert.equal(VERIFIED['Ranitidine'], undefined);
  for (const n of ['Artesunate', 'Oral Rehydration Solution'])
    assert.match(row(n)[6], /not from the two books/, n);
  for (const n of ['Ipratropium (nebulised)', 'Lactulose', 'Folic Acid'])
    assert.match(row(n)[6], /may undertreat/, n);
});

test('lumefantrine amounts all give the same dose, whatever the strength', () => {
  const lines = loadApp().FORMULARY.find(d => d[0] === 'Artemether-Lumefantrine')[4].split('\n').slice(1);
  assert.equal(lines.length, 4);
  const count = x => ({ '½': 0.5, '1½': 1.5 }[x] ?? Number(x));
  const seen = lines.map((line, i) => {
    const target = Number(line.match(/kg: (\d+)\//)[1]);
    assert.equal(target, 20 * (i + 1));
    const tabs = [...line.matchAll(/(\S+) tabs? of (\d+)\//g)].map(m => count(m[1]) * m[2]);
    const syrup = [...line.matchAll(/([\d.]+) mL of (\d+)\//g)].map(m => m[1] / 5 * m[2]);
    for (const mg of [...tabs, ...syrup]) assert.equal(mg, target, line);
    return tabs.length + syrup.length;
  });
  assert.deepEqual(seen, [4, 5, 4, 5]);
});

test('TB combination tablets match the NTEP weight bands', () => {
  const { FORMULARY } = loadApp();
  const child = n => FORMULARY.find(d => d[0] === n)[4];
  const kids = child('Anti-TB Combination Tablets, children (NTEP)');
  for (const line of ['4–7 kg: 1 HRZ + 1 E', '8–11 kg: 2 HRZ + 2 E', '12–15 kg: 3 HRZ + 3 E',
    '16–24 kg: 4 HRZ + 4 E', '25–29 kg: 3 HRZ + 1 A + 3 E', '30–39 kg: 2 HRZ + 2 A + 2 E'])
    assert.ok(kids.split('\n').includes(line), line);
  const adult = child('Anti-TB Combination Tablets, adult strength (NTEP)');
  for (const line of ['>39–49 kg: 3 tablets', '50–64 kg: 4 tablets', '65–75 kg: 5 tablets', '>75 kg: 6 tablets'])
    assert.ok(adult.split('\n').includes(line), line);
});

test('Drug Ref gives IV potassium at 0.5 mEq/kg/hr, not 1', () => {
  assert.ok(HTML.includes('0.5–1 mEq/kg at 0.5 mEq/kg/hr (over 1–2h)'));
  assert.ok(!HTML.includes('mEq/kg over 1h'));
  assert.ok(HTML.includes('1 mEq/kg/hr, critical cases only'));
});

test('heart and kidney cards keep the reviewed limits', () => {
  const { FORMULARY } = loadApp();
  const row = n => FORMULARY.find(d => d[0] === n);
  assert.match(row('Digoxin')[3], /^MICROGRAMS/);
  assert.match(row('Digoxin')[4], /^MICROGRAMS/);
  assert.match(row('Digoxin')[5], /In any one day: 250 micrograms PO or 200 micrograms IV/);
  assert.match(row('Metoprolol')[4], /IV 0\.1 mg\/kg over 1–2 min, may repeat ONCE/);
  assert.match(row('Nifedipine')[4], /^Slow-release tablets only/);
  assert.match(row('Verapamil')[4], /^Not under 2 y/);
  assert.match(row('Carvedilol')[6], /^Cardiologist only/);
  assert.match(row('Hydralazine')[5], /^IV\/IM 20 mg\/dose/);
  assert.ok(!row('Clonidine').slice(3, 7).join().includes('intranasal'));
  assert.match(row('Potassium Chloride')[4], /0\.5–1 mEq\/kg at 0\.5 mEq\/kg\/h over 1–2 h/);
});

test('infection cards keep the reviewed doses and warnings', () => {
  const { FORMULARY } = loadApp();
  const row = n => FORMULARY.find(d => d[0] === n);
  assert.match(row('Benzathine Penicillin')[6], /^NEVER IV/);
  assert.match(row('Amphotericin B (conventional)')[4], /start 0\.25 mg\/kg\/day/);
  assert.match(row('Amphotericin B (conventional)')[5], /^1 mg\/kg\/day/);
  assert.match(row('Amphotericin B (conventional)')[6], /^NEVER give at the liposomal dose/);
  assert.match(row('Amphotericin B (liposomal)')[4], /Fungal infection: 1–5 mg\/kg q24h/);
  assert.match(row('Amphotericin B (liposomal)')[6], /below 3 mg\/kg may fail/);
  assert.match(row('Voriconazole')[4], /≥2 y: IV 6 mg\/kg q12h × 2 doses, then 4 mg\/kg q12h/);
  assert.match(row('Voriconazole')[6], /about HALF the usual child dose/);
  assert.match(row('Nevirapine')[3], /ONCE daily/);
  assert.match(row('Primaquine')[4], /0\.25 mg\/kg once daily × 14 d/);
  assert.match(row('Primaquine')[6], /^Test G6PD first/);
  assert.match(row('Valganciclovir')[4], /Prevention once daily; treatment q12h/);
  assert.ok(!row('Ganciclovir').slice(3, 7).join().includes('30 mg'));
  assert.match(row('Oseltamivir')[4], /not over 12 mg \(<3 mo\), 20 mg \(3–5 mo\), 25 mg \(6–11 mo\)/);
});

test('insulin note adds dextrose in DKA only once glucose is under 300', () => {
  assert.ok(!HTML.includes('ALWAYS run dextrose simultaneously'));
  assert.ok(HTML.includes('Hyperkalaemia: give with dextrose. DKA: add dextrose once glucose is under 300 mg/dL'));
});

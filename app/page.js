'use client';
import { useState, useMemo } from 'react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useLocalStorage } from './hooks/useLocalStorage';

// ─── PIN ──────────────────────────────────────────────────────────────────────
const PIN = '2608';

// ─── DEFAULTS (corrected to match financial document) ─────────────────────────
const DEFAULTS = {
  monthlyBills:   1155,
  emergencyBuffer: 200,
  emergencyCap:   3000,
  ccBalance:     16000,
  ccPastDue:      1500,
  affirmBalance:  1000,
  affirmPastDue:    78,
  affirmMinimum:    38,
  phase1Target:  17000,
  phase2Target:  12000,
  phase3Target:  12000,
  carTotalBudget: 20000,
  carDeposit:     10000,
  aptRentTarget:   1300,
};

const PHASES = [
  { id: 1, name: 'Kill Debt',  icon: '💳', color: '#E84545', desc: 'Destroy $17,000 CC + Affirm debt' },
  { id: 2, name: 'Car Fund',   icon: '🚗', color: '#F0A500', desc: 'Stack $12K for car down payment' },
  { id: 3, name: 'Apt Fund',   icon: '🏠', color: '#1DB954', desc: 'Stack $12K for move-out capital' },
];

const C = {
  bg: '#07090F', sf: '#0F1318', s2: '#161C23', s3: '#1C242E',
  bd: '#1E2733', bd2: '#2E3D4E',
  tx: '#F0F6FC', t2: '#A0B4C8', t3: '#607080',
  red: '#E84545', gold: '#F0A500', green: '#1DB954',
  blue: '#63B3ED', purple: '#9B6DFF', cyan: '#00C2D4',
};

const inp = (x = {}) => ({
  width: '100%', background: C.s3, border: `1px solid ${C.bd}`, borderRadius: 10,
  padding: '11px 14px', color: C.tx, fontSize: 15, fontWeight: 500,
  outline: 'none', boxSizing: 'border-box', fontFamily: 'Outfit, sans-serif',
  transition: 'border-color .2s', ...x,
});
const fmt  = (v) => { if (v == null || isNaN(v)) return '$0'; const a = Math.abs(Math.round(v)); return (v < 0 ? '-$' : '$') + a.toLocaleString(); };
const pct  = (v, t) => t > 0 ? Math.min(100, Math.max(0, (v / t) * 100)) : 0;
const toN  = (v) => parseFloat(String(v || '').replace(/[^0-9.]/g, '')) || 0;
const toYM = (d) => d ? d.slice(0, 7) : '';

// ─── UI ATOMS ─────────────────────────────────────────────────────────────────
function Lbl({ t, c }) {
  return <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: c || C.t3, marginBottom: 7 }}>{t}</p>;
}
function PBar({ value, total, color, height = 8 }) {
  const p = pct(value, total);
  return (
    <div style={{ height, background: C.bd, borderRadius: height / 2, overflow: 'hidden' }}>
      <div style={{ height: '100%', width: `${p}%`, background: color, borderRadius: height / 2, transition: 'width .6s ease' }} />
    </div>
  );
}
function Card({ children, accent, noPad }) {
  return (
    <div style={{ background: C.sf, border: `1px solid ${accent || C.bd}`, borderRadius: 14, overflow: 'hidden' }}>
      <div style={noPad ? {} : { padding: 20 }}>{children}</div>
    </div>
  );
}
function StatBox({ label, value, sub, color, xl }) {
  return (
    <div style={{ background: color ? color + '12' : C.s3, border: `1px solid ${color ? color + '30' : C.bd}`, borderRadius: 12, padding: '16px 18px' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.t3, marginBottom: 8 }}>{label}</p>
      <p style={{ fontSize: xl ? 36 : 26, fontWeight: 900, color: color || C.tx, fontFamily: 'JetBrains Mono, monospace', lineHeight: 1 }}>{value}</p>
      {sub && <p style={{ fontSize: 12, color: C.t2, marginTop: 6, fontWeight: 500 }}>{sub}</p>}
    </div>
  );
}
function CustTip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: C.sf, border: `1px solid ${C.bd}`, borderRadius: 10, padding: '10px 14px' }}>
      <p style={{ fontSize: 11, color: C.t3, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 6 }}>{label}</p>
      {payload.map((p, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 3 }}>
          <div style={{ width: 7, height: 7, borderRadius: '50%', background: p.color }} />
          <span style={{ fontSize: 13, color: C.t2, fontWeight: 500 }}>{p.name}:</span>
          <span style={{ fontSize: 13, fontWeight: 700, color: C.tx, fontFamily: 'JetBrains Mono, monospace' }}>${(p.value || 0).toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
}

// ─── DISTRIBUTION ENGINE ──────────────────────────────────────────────────────
// Rules (per financial document, enforced exactly):
//   1. Bills ($1,155) — ONLY on first deal of each calendar month. Zero on 2nd+ deal same month.
//   2. Emergency $200/deal until $3,000 cap. Once capped, $200 redirects to active phase.
//   3. Phase 1: past due (Affirm $78 first, CC $1,500 second) clears from debt allocation.
//   4. Phase 1 split: Affirm gets $38/deal minimum until cleared, rest (95%+) attacks CC principal.
//   5. Every dollar is named. Nothing unaccounted.
function distribute({ amount, phase, cfg, logs, emergencyBalance, affirmRemaining, ccRemaining, pastDueCleared, totalPastDue, dealDate }) {
  let rem = amount;
  const bd = {
    amount,
    billsPaid: 0, billsSkipped: false,
    toEmergency: 0, emergencyRerouted: false,
    affirmPastDuePaid: 0, ccPastDuePaid: 0, clearedPastDue: false,
    affirmPrincipalPaid: 0, ccPrincipalPaid: 0, debtPaid: 0,
    toCar: 0, toApt: 0,
    unallocated: 0, phase,
    type: phase === 1 ? 'debt' : phase === 2 ? 'car' : 'apt',
  };

  // STEP 1 — Bills: only first deal of calendar month
  const dealMonth = toYM(dealDate);
  const billsPaidThisMonth = logs.some(l => toYM(l.date) === dealMonth && (l.billsPaid || 0) > 0);
  if (!billsPaidThisMonth) {
    bd.billsPaid = Math.min(rem, cfg.monthlyBills);
    rem -= bd.billsPaid;
  } else {
    bd.billsSkipped = true;
  }

  // STEP 2 — Emergency: $200/deal until $3,000 cap
  const emgRoom = cfg.emergencyCap - emergencyBalance;
  if (emgRoom > 0) {
    bd.toEmergency = Math.min(rem, Math.min(cfg.emergencyBuffer, emgRoom));
    rem -= bd.toEmergency;
  } else {
    bd.emergencyRerouted = true; // $200 stays in rem, flows to active phase
  }

  // STEP 3 — Active phase
  if (rem <= 0) { bd.unallocated = 0; return bd; }

  if (phase === 1) {
    // Past due first — Affirm $78 then CC $1,500
    if (!pastDueCleared && totalPastDue > 0) {
      const pastDuePay = Math.min(rem, totalPastDue);
      bd.affirmPastDuePaid = Math.min(pastDuePay, cfg.affirmPastDue);
      bd.ccPastDuePaid     = Math.min(pastDuePay - bd.affirmPastDuePaid, cfg.ccPastDue);
      bd.clearedPastDue    = pastDuePay >= totalPastDue;
      rem -= pastDuePay;
    }
    // Affirm principal — $38 minimum per deal until cleared
    const affirmLeft = Math.max(0, affirmRemaining - bd.affirmPastDuePaid);
    if (rem > 0 && affirmLeft > 0) {
      bd.affirmPrincipalPaid = Math.min(rem, Math.max(cfg.affirmMinimum, affirmLeft));
      rem -= bd.affirmPrincipalPaid;
    }
    // CC — everything left
    const ccLeft = Math.max(0, ccRemaining - bd.ccPastDuePaid);
    if (rem > 0 && ccLeft > 0) {
      bd.ccPrincipalPaid = Math.min(rem, ccLeft);
      rem -= bd.ccPrincipalPaid;
    }
    bd.debtPaid = bd.affirmPastDuePaid + bd.ccPastDuePaid + bd.affirmPrincipalPaid + bd.ccPrincipalPaid;

  } else if (phase === 2) {
    bd.toCar = rem; rem = 0;
  } else if (phase === 3) {
    bd.toApt = rem; rem = 0;
  }

  bd.unallocated = Math.max(0, rem);
  return bd;
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────
export default function FinancialController() {
  const [pin, setPin]             = useState('');
  const [unlocked, setUnlocked]   = useState(false);
  const [pinErr, setPinErr]       = useState(false);
  const [tab, setTab]             = useState('dashboard');
  const [showSettings, setShowSettings] = useState(false);

  const [cfg, setCfg]     = useLocalStorage('fc_config', DEFAULTS);
  const [logs, setLogs]   = useLocalStorage('fc_logs', []);
  const [phase, setPhase] = useLocalStorage('fc_phase', 1);

  const [fAmount, setFAmount] = useState('');
  const [fDate,   setFDate]   = useState(new Date().toISOString().split('T')[0]);
  const [fNote,   setFNote]   = useState('');

  // ── Derived balances ─────────────────────────────────────────────────────────
  const pastDueCleared  = useMemo(() => logs.some(l => l.clearedPastDue), [logs]);
  const totalPastDue    = cfg.ccPastDue + cfg.affirmPastDue;
  const affirmPaidTotal = useMemo(() => logs.reduce((s, l) => s + (l.affirmPastDuePaid || 0) + (l.affirmPrincipalPaid || 0), 0), [logs]);
  const ccPaidTotal     = useMemo(() => logs.reduce((s, l) => s + (l.ccPastDuePaid || 0) + (l.ccPrincipalPaid || 0), 0), [logs]);
  const affirmRemaining = useMemo(() => Math.max(0, cfg.affirmBalance - affirmPaidTotal), [cfg, affirmPaidTotal]);
  const ccRemaining     = useMemo(() => Math.max(0, cfg.ccBalance - ccPaidTotal), [cfg, ccPaidTotal]);
  const totalDebt       = useMemo(() => affirmRemaining + ccRemaining, [affirmRemaining, ccRemaining]);
  const emergencyBalance = useMemo(() => Math.min(cfg.emergencyCap, logs.reduce((s, l) => s + (l.toEmergency || 0), 0)), [cfg, logs]);
  const carBalance      = useMemo(() => logs.reduce((s, l) => s + (l.toCar || 0), 0), [logs]);
  const aptBalance      = useMemo(() => logs.reduce((s, l) => s + (l.toApt || 0), 0), [logs]);
  const totalBillsPaid  = useMemo(() => logs.reduce((s, l) => s + (l.billsPaid || 0), 0), [logs]);
  const totalIncome     = useMemo(() => logs.reduce((s, l) => s + l.amount, 0), [logs]);
  const totalDebtPaid   = useMemo(() => logs.reduce((s, l) => s + (l.debtPaid || 0), 0), [logs]);

  const phaseProgress = useMemo(() => {
    if (phase === 1) return { current: cfg.phase1Target - totalDebt, target: cfg.phase1Target };
    if (phase === 2) return { current: carBalance, target: cfg.phase2Target };
    return { current: aptBalance, target: cfg.phase3Target };
  }, [phase, totalDebt, carBalance, aptBalance, cfg]);

  const chartData = useMemo(() => {
    let cumDebt = cfg.ccBalance + cfg.affirmBalance, cumCar = 0, cumApt = 0, cumEmg = 0;
    return logs.map(l => {
      cumDebt = Math.max(0, cumDebt - (l.debtPaid || 0));
      cumCar += l.toCar || 0; cumApt += l.toApt || 0;
      cumEmg = Math.min(cfg.emergencyCap, cumEmg + (l.toEmergency || 0));
      return {
        date: new Date(l.date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        'Debt Remaining': Math.round(cumDebt), 'Car Fund': Math.round(cumCar),
        'Apt Fund': Math.round(cumApt), 'Emergency': Math.round(cumEmg),
      };
    });
  }, [logs, cfg]);

  const preview = useMemo(() => {
    const amt = toN(fAmount);
    if (!amt) return null;
    return distribute({ amount: amt, phase, cfg, logs, emergencyBalance, affirmRemaining, ccRemaining, pastDueCleared, totalPastDue, dealDate: fDate });
  }, [fAmount, fDate, phase, cfg, logs, emergencyBalance, affirmRemaining, ccRemaining, pastDueCleared, totalPastDue]);

  function unlock() {
    if (pin === PIN) { setUnlocked(true); setPinErr(false); }
    else { setPinErr(true); setPin(''); }
  }

  function logIncome() {
    const amount = toN(fAmount);
    if (amount <= 0) return;
    const bd = distribute({ amount, phase, cfg, logs, emergencyBalance, affirmRemaining, ccRemaining, pastDueCleared, totalPastDue, dealDate: fDate });
    setLogs(p => [...p, {
      id: Date.now(), date: fDate, amount,
      note: fNote.trim() || `Owner Pay — ${new Date(fDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`,
      ...bd,
    }]);
    setFAmount(''); setFDate(new Date().toISOString().split('T')[0]); setFNote('');
  }

  function deleteLog(id) { setLogs(p => p.filter(l => l.id !== id)); }

  const TABS = [
    { id: 'dashboard', label: 'Dashboard' }, { id: 'income', label: 'Log Income' },
    { id: 'debt', label: 'Debt' }, { id: 'phases', label: 'Phases' }, { id: 'history', label: 'History' },
  ];

  if (!unlocked) {
    return (
      <div style={{ minHeight: '100vh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, fontFamily: 'Outfit, sans-serif' }}>
        <div style={{ background: C.sf, border: `1px solid ${C.bd2}`, borderRadius: 20, padding: 44, width: '100%', maxWidth: 380, textAlign: 'center', boxShadow: '0 24px 64px rgba(0,0,0,.7)' }}>
          <div style={{ width: 64, height: 64, borderRadius: 18, background: C.blue + '20', border: `1px solid ${C.blue}40`, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px', fontSize: 28 }}>💰</div>
          <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.2em', textTransform: 'uppercase', color: C.blue, marginBottom: 8 }}>Financial Controller</p>
          <h1 style={{ fontSize: 24, fontWeight: 900, color: C.tx, marginBottom: 8 }}>Personal System</h1>
          <p style={{ fontSize: 14, color: C.t2, fontWeight: 500, marginBottom: 28 }}>Confidential. Enter PIN.</p>
          <input type="password" value={pin} maxLength={4}
            onChange={e => { setPin(e.target.value); setPinErr(false); }}
            onKeyDown={e => e.key === 'Enter' && unlock()}
            placeholder="• • • •"
            style={{ ...inp({ fontSize: 30, letterSpacing: '0.4em', textAlign: 'center', marginBottom: 10, fontFamily: 'JetBrains Mono, monospace', fontWeight: 700, border: `2px solid ${pinErr ? C.red : C.bd}` }) }}
            autoFocus />
          {pinErr && <p style={{ fontSize: 13, color: C.red, fontWeight: 600, marginBottom: 10 }}>Wrong PIN</p>}
          <button onClick={unlock} style={{ width: '100%', padding: 14, background: C.blue, color: '#000', border: 'none', borderRadius: 12, fontSize: 15, fontWeight: 800, cursor: 'pointer' }}>Unlock</button>
        </div>
      </div>
    );
  }

  const activePhase = PHASES[phase - 1];

  return (
    <div style={{ minHeight: '100vh', background: C.bg, fontFamily: 'Outfit, sans-serif', paddingBottom: 80 }}>

      {/* SETTINGS */}
      {showSettings && (
        <div onClick={e => e.target === e.currentTarget && setShowSettings(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.85)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
          <div style={{ background: C.sf, border: `1px solid ${C.bd2}`, borderRadius: 18, padding: 28, width: '100%', maxWidth: 520, maxHeight: '90vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <p style={{ fontSize: 16, fontWeight: 800, color: C.tx }}>Settings</p>
              <button onClick={() => setShowSettings(false)} style={{ background: 'none', border: 'none', color: C.t3, cursor: 'pointer', fontSize: 22 }}>×</button>
            </div>
            <div style={{ background: C.red + '12', border: `1px solid ${C.red}30`, borderRadius: 10, padding: '10px 14px' }}>
              <p style={{ fontSize: 12, color: C.red, fontWeight: 700 }}>⚠ Only update when real balances change. Editing here does not undo logged income entries.</p>
            </div>
            {[
              ['Monthly Bills', 'monthlyBills', 'Rent $500 · Phone/WiFi $130 · Gas $100 · Gym $25 · Food $250 · Misc $150 = $1,155'],
              ['Emergency Buffer / Deal', 'emergencyBuffer', '$200 per deal until cap — then redirects to active phase'],
              ['Emergency Cap', 'emergencyCap', 'Stop contributing at $3,000'],
              ['CC Balance', 'ccBalance', 'Current credit card principal'],
              ['CC Past Due', 'ccPastDue', 'Set to $0 once cleared via tracker'],
              ['Affirm Balance', 'affirmBalance', 'Current Affirm principal'],
              ['Affirm Past Due', 'affirmPastDue', 'Set to $0 once cleared via tracker'],
              ['Affirm Monthly Minimum', 'affirmMinimum', '$38/deal minimum until Affirm is cleared'],
              ['Phase 1 Target', 'phase1Target', '$17,000 total — CC $16K + Affirm $1K'],
              ['Phase 2 Target (Car)', 'phase2Target', '$12,000 down payment'],
              ['Phase 3 Target (Apt)', 'phase3Target', '$12,000 move-out capital'],
            ].map(([label, key, hint]) => (
              <div key={key}>
                <Lbl t={label} />
                <p style={{ fontSize: 12, color: C.t3, marginBottom: 5, fontWeight: 500 }}>{hint}</p>
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: C.t3, fontSize: 14, pointerEvents: 'none' }}>$</span>
                  <input type="number" value={cfg[key]} onChange={e => setCfg(p => ({ ...p, [key]: toN(e.target.value) }))}
                    style={inp({ paddingLeft: 28, fontFamily: 'JetBrains Mono, monospace', fontWeight: 700 })} />
                </div>
              </div>
            ))}
            <div>
              <Lbl t="Active Phase" />
              <div style={{ display: 'flex', gap: 8 }}>
                {PHASES.map(ph => (
                  <button key={ph.id} onClick={() => setPhase(ph.id)}
                    style={{ flex: 1, padding: '10px 6px', borderRadius: 10, border: `1px solid ${phase === ph.id ? ph.color + '60' : C.bd}`, background: phase === ph.id ? ph.color + '15' : C.s3, color: phase === ph.id ? ph.color : C.t3, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>
                    {ph.name}
                  </button>
                ))}
              </div>
              <p style={{ fontSize: 11, color: C.t3, marginTop: 6, fontWeight: 500 }}>Only advance when current phase target is fully hit. Rule #09.</p>
            </div>
            <button onClick={() => setShowSettings(false)}
              style={{ padding: 13, background: C.blue, color: '#000', border: 'none', borderRadius: 10, fontSize: 14, fontWeight: 800, cursor: 'pointer' }}>Done</button>
          </div>
        </div>
      )}

      {/* NAV */}
      <nav style={{ borderBottom: `1px solid ${C.bd}`, background: C.sf, padding: '0 24px', height: 60, display: 'flex', alignItems: 'center', gap: 12, position: 'sticky', top: 0, zIndex: 50 }}>
        <div style={{ width: 36, height: 36, borderRadius: 10, background: C.blue + '20', border: `1px solid ${C.blue}30`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18 }}>💰</div>
        <div>
          <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.2em', textTransform: 'uppercase', color: C.blue, lineHeight: 1 }}>Financial Controller</p>
          <p style={{ fontSize: 14, fontWeight: 700, color: C.tx, lineHeight: 1.4 }}>Personal System</p>
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 14px 5px 10px', background: activePhase.color + '12', border: `1px solid ${activePhase.color}30`, borderRadius: 24 }}>
          <span style={{ fontSize: 16 }}>{activePhase.icon}</span>
          <p style={{ fontSize: 13, fontWeight: 700, color: activePhase.color }}>Phase {phase} — {activePhase.name}</p>
        </div>
        <button onClick={() => setShowSettings(true)}
          style={{ padding: '7px 14px', background: C.s3, border: `1px solid ${C.bd}`, borderRadius: 8, color: C.t3, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>⚙ Settings</button>
      </nav>

      {/* TABS */}
      <div style={{ borderBottom: `1px solid ${C.bd}`, background: C.sf, padding: '0 24px', display: 'flex' }}>
        {TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            style={{ padding: '12px 16px', background: 'none', border: 'none', borderBottom: `2px solid ${tab === t.id ? C.blue : 'transparent'}`, color: tab === t.id ? C.blue : C.t3, fontWeight: tab === t.id ? 700 : 500, fontSize: 13, cursor: 'pointer', transition: 'all .15s', whiteSpace: 'nowrap' }}>
            {t.label}
          </button>
        ))}
      </div>

      <div style={{ maxWidth: 900, margin: '0 auto', padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>

        {/* ── DASHBOARD ──────────────────────────────────────────────────────── */}
        {tab === 'dashboard' && (<>
          {!pastDueCleared && (
            <div style={{ background: C.red + '12', border: `1px solid ${C.red}40`, borderRadius: 14, padding: '16px 20px', display: 'flex', gap: 14 }}>
              <div style={{ width: 44, height: 44, borderRadius: 12, background: C.red + '20', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, flexShrink: 0 }}>🚨</div>
              <div>
                <p style={{ fontSize: 15, fontWeight: 800, color: C.red, marginBottom: 4 }}>Past Due — Clears From Phase 1 Money Next Deal</p>
                <p style={{ fontSize: 13, color: C.t2, fontWeight: 500 }}>
                  Affirm {fmt(cfg.affirmPastDue)} + CC {fmt(cfg.ccPastDue)} = <strong style={{ color: C.tx }}>{fmt(totalPastDue)} total.</strong> Bills and emergency pull first, then this clears from Phase 1 debt allocation.
                </p>
              </div>
            </div>
          )}

          <div style={{ background: C.sf, border: `1px solid ${C.bd}`, borderRadius: 14, padding: 24 }}>
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: C.t3, marginBottom: 16 }}>
              {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
            </p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
              <StatBox label="Total Debt Remaining" value={fmt(totalDebt)} sub={`started at ${fmt(cfg.ccBalance + cfg.affirmBalance)}`} color={C.red} xl />
              <StatBox label={`Phase ${phase} Progress`} value={fmt(phaseProgress.current)} sub={`of ${fmt(phaseProgress.target)} target`} color={activePhase.color} />
              <StatBox label="Emergency Fund" value={fmt(emergencyBalance)} sub={`${pct(emergencyBalance, cfg.emergencyCap).toFixed(0)}% of ${fmt(cfg.emergencyCap)} cap`} color={C.blue} />
            </div>
            <div style={{ marginTop: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                <p style={{ fontSize: 12, fontWeight: 700, color: activePhase.color }}>{activePhase.name} — {pct(phaseProgress.current, phaseProgress.target).toFixed(0)}%</p>
                <p style={{ fontSize: 12, color: C.t3, fontWeight: 500 }}>{fmt(Math.max(0, phaseProgress.target - phaseProgress.current))} remaining</p>
              </div>
              <PBar value={phaseProgress.current} total={phaseProgress.target} color={activePhase.color} height={10} />
            </div>
          </div>

          {/* 5 Accounts */}
          <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: C.t3 }}>5-Account Snapshot</p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 }}>
            {[
              { label: 'Bills & Fixed',  icon: '🏠', value: fmt(totalBillsPaid),             sub: `${fmt(cfg.monthlyBills)}/mo — first deal each month only`, color: C.blue,   prog: { v: logs.length, t: Math.max(1, logs.length) } },
              { label: 'Debt Destroy',   icon: '⚔️',  value: fmt(cfg.phase1Target - totalDebt), sub: `${fmt(totalDebt)} remaining`,                              color: C.red,    prog: { v: cfg.phase1Target - totalDebt, t: cfg.phase1Target } },
              { label: 'Emergency',      icon: '🛡️', value: fmt(emergencyBalance),            sub: `${pct(emergencyBalance, cfg.emergencyCap).toFixed(0)}% of ${fmt(cfg.emergencyCap)}`, color: C.purple, prog: { v: emergencyBalance, t: cfg.emergencyCap } },
              { label: 'Car Fund',       icon: '🚗', value: fmt(carBalance),                  sub: `target ${fmt(cfg.phase2Target)}`,                           color: C.gold,   prog: { v: carBalance, t: cfg.phase2Target } },
              { label: 'Apt Fund',       icon: '🏢', value: fmt(aptBalance),                  sub: `target ${fmt(cfg.phase3Target)}`,                           color: C.green,  prog: { v: aptBalance, t: cfg.phase3Target } },
            ].map(a => (
              <div key={a.label} style={{ background: a.color + '10', border: `1px solid ${a.color}25`, borderRadius: 12, padding: '14px 16px' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
                  <span style={{ fontSize: 18 }}>{a.icon}</span>
                  <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: a.color }}>{a.label}</p>
                </div>
                <p style={{ fontSize: 22, fontWeight: 900, color: C.tx, fontFamily: 'JetBrains Mono, monospace', lineHeight: 1, marginBottom: 6 }}>{a.value}</p>
                <p style={{ fontSize: 11, color: C.t3, fontWeight: 500, marginBottom: 10 }}>{a.sub}</p>
                <PBar value={a.prog.v} total={a.prog.t} color={a.color} height={5} />
              </div>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 12 }}>
            {[['Total Income', fmt(totalIncome), C.blue], ['Deals Logged', String(logs.length), C.t2], ['Total Debt Paid', fmt(totalDebtPaid), C.red], ['Bills Covered', fmt(totalBillsPaid), C.t2]].map(([l, v, c]) => (
              <div key={l} style={{ background: C.s3, border: `1px solid ${C.bd}`, borderRadius: 10, padding: '13px 14px', textAlign: 'center' }}>
                <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.t3, marginBottom: 6 }}>{l}</p>
                <p style={{ fontSize: 20, fontWeight: 800, color: c, fontFamily: 'JetBrains Mono, monospace' }}>{v}</p>
              </div>
            ))}
          </div>

          {chartData.length > 0 && (
            <Card>
              <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: C.t3, marginBottom: 16 }}>Progress Over Time</p>
              <ResponsiveContainer width="100%" height={220}>
                <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    {[['gD', C.red], ['gC', C.gold], ['gA', C.green], ['gE', C.purple]].map(([id, color]) => (
                      <linearGradient key={id} id={id} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={color} stopOpacity={0.3} />
                        <stop offset="95%" stopColor={color} stopOpacity={0} />
                      </linearGradient>
                    ))}
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={C.bd} vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: C.t3 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: C.t3 }} axisLine={false} tickLine={false} tickFormatter={v => '$' + (v / 1000).toFixed(0) + 'K'} />
                  <Tooltip content={<CustTip />} />
                  <Area type="monotone" dataKey="Debt Remaining" stroke={C.red}    fill="url(#gD)" strokeWidth={2} />
                  <Area type="monotone" dataKey="Emergency"      stroke={C.purple} fill="url(#gE)" strokeWidth={2} />
                  <Area type="monotone" dataKey="Car Fund"       stroke={C.gold}   fill="url(#gC)" strokeWidth={2} />
                  <Area type="monotone" dataKey="Apt Fund"       stroke={C.green}  fill="url(#gA)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </Card>
          )}
          {logs.length === 0 && (
            <div style={{ textAlign: 'center', padding: '40px 0', color: C.t3, fontSize: 14, fontWeight: 500 }}>
              No income logged yet — go to <strong style={{ color: C.blue }}>Log Income</strong> to record your first Owner Pay
            </div>
          )}
        </>)}

        {/* ── LOG INCOME ─────────────────────────────────────────────────────── */}
        {tab === 'income' && (<>
          <div style={{ background: C.sf, border: `1px solid ${C.bd}`, borderRadius: 14, padding: 24 }}>
            <p style={{ fontSize: 16, fontWeight: 800, color: C.tx, marginBottom: 6 }}>Log Owner Pay</p>
            <p style={{ fontSize: 13, color: C.t2, fontWeight: 500, lineHeight: 1.7, marginBottom: 20 }}>
              Enter your 30% personal take from the Revenue Tracker. Every dollar is distributed automatically — no guessing, no discretion.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 }}>
              <div>
                <Lbl t="Owner Pay Amount" c={C.blue} />
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: C.t3, fontSize: 14, pointerEvents: 'none' }}>$</span>
                  <input type="text" value={fAmount} onChange={e => setFAmount(e.target.value.replace(/[^0-9.]/g, ''))}
                    placeholder="0.00" autoFocus
                    style={inp({ paddingLeft: 28, fontFamily: 'JetBrains Mono, monospace', fontWeight: 700, fontSize: 16 })} />
                </div>
                <p style={{ fontSize: 12, color: C.t3, marginTop: 5 }}>Your 30% from the business Revenue Tracker</p>
              </div>
              <div>
                <Lbl t="Deal Date" />
                <input type="date" value={fDate} onChange={e => setFDate(e.target.value)} style={inp({ colorScheme: 'dark', fontWeight: 600 })} />
                <p style={{ fontSize: 12, color: C.t3, marginTop: 5 }}>Date determines whether bills are pulled this month</p>
              </div>
            </div>

            <div style={{ marginBottom: 20 }}>
              <Lbl t="Note (optional)" />
              <input value={fNote} onChange={e => setFNote(e.target.value)} placeholder="Deal address, property, closing ref..." style={inp()} />
            </div>

            {/* Distribution preview */}
            {preview && (() => {
              const allocated = (preview.billsPaid || 0) + (preview.toEmergency || 0) +
                (preview.affirmPastDuePaid || 0) + (preview.ccPastDuePaid || 0) +
                (preview.affirmPrincipalPaid || 0) + (preview.ccPrincipalPaid || 0) +
                (preview.toCar || 0) + (preview.toApt || 0);
              const rows = [
                preview.billsSkipped
                  ? { label: '🏠 Bills & Fixed', detail: 'Already paid this month — $0 pulled', amount: null, color: C.t3 }
                  : { label: '🏠 Bills & Fixed', detail: 'Rent $500 · Phone $130 · Gas $100 · Gym $25 · Food $250 · Misc $150', amount: preview.billsPaid, color: C.blue },
                preview.emergencyRerouted
                  ? { label: '🛡️ Emergency', detail: `Cap ${fmt(cfg.emergencyCap)} already full — $200 redirected to ${activePhase.name}`, amount: null, color: C.t3 }
                  : { label: '🛡️ Emergency', detail: `${fmt(emergencyBalance + (preview.toEmergency || 0))} / ${fmt(cfg.emergencyCap)} after this deal`, amount: preview.toEmergency, color: C.purple },
                ...(!pastDueCleared && (preview.affirmPastDuePaid || 0) > 0 ? [{ label: '🚨 Affirm Past Due', detail: 'Cleared first before principal', amount: preview.affirmPastDuePaid, color: C.red }] : []),
                ...(!pastDueCleared && (preview.ccPastDuePaid || 0) > 0 ? [{ label: '🚨 CC Past Due', detail: 'Cleared after Affirm past due', amount: preview.ccPastDuePaid, color: C.red }] : []),
                ...((preview.affirmPrincipalPaid || 0) > 0 ? [{ label: 'Affirm Principal', detail: `$${cfg.affirmMinimum}/deal minimum · ${fmt(affirmRemaining)} remaining`, amount: preview.affirmPrincipalPaid, color: C.gold }] : []),
                ...((preview.ccPrincipalPaid || 0) > 0 ? [{ label: 'CC Principal — Aggressive', detail: `${fmt(ccRemaining)} remaining · 18% APR`, amount: preview.ccPrincipalPaid, color: C.red }] : []),
                ...((preview.toCar || 0) > 0 ? [{ label: '🚗 Car Fund', detail: `${fmt(carBalance + preview.toCar)} / ${fmt(cfg.phase2Target)} after this deal`, amount: preview.toCar, color: C.gold }] : []),
                ...((preview.toApt || 0) > 0 ? [{ label: '🏢 Apt Fund', detail: `${fmt(aptBalance + preview.toApt)} / ${fmt(cfg.phase3Target)} after this deal`, amount: preview.toApt, color: C.green }] : []),
              ];
              return (
                <div style={{ background: C.s2, border: `1px solid ${C.bd}`, borderRadius: 12, padding: 18, marginBottom: 20 }}>
                  <p style={{ fontSize: 11, fontWeight: 700, color: activePhase.color, letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: 14 }}>
                    Distribution — {fmt(preview.amount)} — Every Dollar Accounted For
                  </p>
                  {rows.map((row, i) => (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: i < rows.length - 1 ? `1px solid ${C.bd}` : 'none' }}>
                      <div>
                        <p style={{ fontSize: 14, color: row.amount != null ? C.tx : C.t3, fontWeight: 600 }}>{row.label}</p>
                        <p style={{ fontSize: 11, color: C.t3, marginTop: 2, fontWeight: 500 }}>{row.detail}</p>
                      </div>
                      <p style={{ fontSize: 15, fontWeight: 800, color: row.amount != null ? row.color : C.t3, fontFamily: 'JetBrains Mono, monospace', minWidth: 80, textAlign: 'right' }}>
                        {row.amount != null ? fmt(row.amount) : '—'}
                      </p>
                    </div>
                  ))}
                  <div style={{ marginTop: 14, padding: '12px 14px', background: allocated === preview.amount ? C.green + '12' : C.red + '12', border: `1px solid ${allocated === preview.amount ? C.green + '30' : C.red + '30'}`, borderRadius: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: C.t2 }}>In: {fmt(preview.amount)}</span>
                      <span style={{ fontSize: 13, fontWeight: 700, color: C.t2 }}>Allocated: {fmt(allocated)}</span>
                      <span style={{ fontSize: 13, fontWeight: 800, color: allocated === preview.amount ? C.green : C.red }}>
                        {allocated === preview.amount ? '✓ Fully Allocated' : `⚠ ${fmt(preview.amount - allocated)} unallocated`}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })()}

            <button onClick={logIncome} disabled={toN(fAmount) <= 0}
              style={{ width: '100%', padding: 14, background: toN(fAmount) > 0 ? C.blue : C.s3, color: toN(fAmount) > 0 ? '#000' : C.t3, border: 'none', borderRadius: 10, fontSize: 15, fontWeight: 800, cursor: toN(fAmount) > 0 ? 'pointer' : 'default', transition: 'all .2s' }}>
              Log Income & Distribute
            </button>
          </div>

          {logs.length > 0 && (
            <Card>
              <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: C.t3, marginBottom: 14 }}>Recent Entries</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[...logs].reverse().slice(0, 10).map(l => (
                  <div key={l.id} style={{ display: 'grid', gridTemplateColumns: '100px 1fr auto auto', gap: 12, alignItems: 'center', background: C.s3, borderRadius: 10, padding: '12px 14px', border: `1px solid ${C.bd}` }}>
                    <p style={{ fontSize: 12, color: C.t3, fontFamily: 'JetBrains Mono, monospace', fontWeight: 600 }}>{l.date}</p>
                    <div>
                      <p style={{ fontSize: 13, color: C.tx, fontWeight: 600 }}>{l.note}</p>
                      <p style={{ fontSize: 11, color: C.t3, marginTop: 2 }}>
                        Bills {l.billsSkipped ? '(skipped)' : fmt(l.billsPaid || 0)} · Emg {fmt(l.toEmergency || 0)} · Debt {fmt(l.debtPaid || 0)}
                        {(l.toCar || 0) > 0 && ` · Car ${fmt(l.toCar)}`}
                        {(l.toApt || 0) > 0 && ` · Apt ${fmt(l.toApt)}`}
                      </p>
                    </div>
                    <p style={{ fontSize: 16, fontWeight: 800, color: C.blue, fontFamily: 'JetBrains Mono, monospace' }}>{fmt(l.amount)}</p>
                    <button onClick={() => deleteLog(l.id)} style={{ background: 'none', border: 'none', color: C.t3, cursor: 'pointer', fontSize: 18 }}>×</button>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </>)}

        {/* ── DEBT ───────────────────────────────────────────────────────────── */}
        {tab === 'debt' && (<>
          {!pastDueCleared
            ? <div style={{ background: C.red + '12', border: `1px solid ${C.red}40`, borderRadius: 12, padding: '14px 18px' }}>
                <p style={{ fontSize: 14, fontWeight: 800, color: C.red, marginBottom: 4 }}>🚨 Past Due Pending</p>
                <p style={{ fontSize: 13, color: C.t2, fontWeight: 500 }}>Affirm {fmt(cfg.affirmPastDue)} + CC {fmt(cfg.ccPastDue)} = {fmt(totalPastDue)}. Bills and emergency pull first on next deal — then this clears from Phase 1 allocation.</p>
              </div>
            : <div style={{ background: C.green + '12', border: `1px solid ${C.green}30`, borderRadius: 12, padding: '14px 18px' }}>
                <p style={{ fontSize: 14, fontWeight: 700, color: C.green }}>✓ Past Due Cleared — Full Phase 1 power now attacks CC principal</p>
              </div>
          }

          <Card accent={C.red + '40'}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
              <div>
                <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.red, marginBottom: 6 }}>Credit Card — 18% APR</p>
                <p style={{ fontSize: 36, fontWeight: 900, color: ccRemaining > 0 ? C.red : C.green, fontFamily: 'JetBrains Mono, monospace', lineHeight: 1 }}>{fmt(ccRemaining)}</p>
                <p style={{ fontSize: 13, color: C.t2, marginTop: 6, fontWeight: 500 }}>started {fmt(cfg.ccBalance)} · paid {fmt(ccPaidTotal)}</p>
              </div>
              {ccRemaining === 0 && <div style={{ padding: '6px 14px', background: C.green + '20', border: `1px solid ${C.green}40`, borderRadius: 8, color: C.green, fontSize: 13, fontWeight: 700 }}>✓ CLEARED</div>}
            </div>
            <PBar value={cfg.ccBalance - ccRemaining} total={cfg.ccBalance} color={C.red} height={8} />
            <p style={{ fontSize: 12, color: C.t3, marginTop: 8, fontWeight: 500 }}>{pct(cfg.ccBalance - ccRemaining, cfg.ccBalance).toFixed(0)}% paid off — {fmt(ccRemaining)} remaining</p>
          </Card>

          <Card accent={C.gold + '40'}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
              <div>
                <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: C.gold, marginBottom: 6 }}>Affirm — {fmt(cfg.affirmMinimum)}/deal minimum</p>
                <p style={{ fontSize: 36, fontWeight: 900, color: affirmRemaining > 0 ? C.gold : C.green, fontFamily: 'JetBrains Mono, monospace', lineHeight: 1 }}>{fmt(affirmRemaining)}</p>
                <p style={{ fontSize: 13, color: C.t2, marginTop: 6, fontWeight: 500 }}>started {fmt(cfg.affirmBalance)} · paid {fmt(affirmPaidTotal)}</p>
              </div>
              {affirmRemaining === 0 && <div style={{ padding: '6px 14px', background: C.green + '20', border: `1px solid ${C.green}40`, borderRadius: 8, color: C.green, fontSize: 13, fontWeight: 700 }}>✓ CLEARED</div>}
            </div>
            <PBar value={cfg.affirmBalance - affirmRemaining} total={cfg.affirmBalance} color={C.gold} height={8} />
            <p style={{ fontSize: 12, color: C.t3, marginTop: 8, fontWeight: 500 }}>{pct(cfg.affirmBalance - affirmRemaining, cfg.affirmBalance).toFixed(0)}% paid off — {fmt(affirmRemaining)} remaining</p>
          </Card>

          <Card>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: C.t3, marginBottom: 14 }}>Enforced Payoff Sequence</p>
            {[
              { step: '01', label: 'Clear Affirm past due ($78)', done: pastDueCleared, color: C.red },
              { step: '02', label: 'Clear CC past due ($1,500)', done: pastDueCleared, color: C.red },
              { step: '03', label: `Affirm minimum $${cfg.affirmMinimum}/deal until cleared`, done: affirmRemaining === 0, color: C.gold },
              { step: '04', label: 'CC principal — everything left (95%+ of debt money)', done: ccRemaining === 0, color: C.blue },
            ].map(s => (
              <div key={s.step} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 0', borderBottom: `1px solid ${C.bd}` }}>
                <div style={{ width: 32, height: 32, borderRadius: 8, background: s.done ? C.green + '20' : C.s3, border: `1px solid ${s.done ? C.green + '40' : C.bd}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: s.done ? C.green : C.t3, flexShrink: 0 }}>
                  {s.done ? '✓' : s.step}
                </div>
                <p style={{ flex: 1, fontSize: 14, color: s.done ? C.t3 : C.tx, fontWeight: 500, textDecoration: s.done ? 'line-through' : 'none' }}>{s.label}</p>
              </div>
            ))}
          </Card>

          {/* Deal reference table */}
          <Card>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: C.t3, marginBottom: 14 }}>Deal Size Reference — Phase 1 (first deal of month)</p>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>{['Deal Size', 'Your 30%', '− Bills', '− Emg', '= Debt Payment', 'Affirm Min', 'CC Principal'].map(h => (
                    <th key={h} style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: C.t3, textAlign: 'left', padding: '0 10px 10px 0', borderBottom: `1px solid ${C.bd}` }}>{h}</th>
                  ))}</tr>
                </thead>
                <tbody>
                  {[5000, 9000, 10000, 17000, 20000, 40000].map(deal => {
                    const personal = deal * 0.30;
                    const bills    = Math.min(personal, cfg.monthlyBills);
                    const afterB   = Math.max(0, personal - bills);
                    const emg      = Math.min(afterB, cfg.emergencyBuffer);
                    const debt     = Math.max(0, afterB - emg);
                    const affirm   = Math.min(debt, cfg.affirmMinimum);
                    const cc       = Math.max(0, debt - affirm);
                    return (
                      <tr key={deal}>
                        {[
                          [fmt(deal),    deal >= 17000 ? C.green : C.tx, true],
                          [fmt(personal), C.blue,   false],
                          [fmt(bills),    C.t2,     false],
                          [fmt(emg),      C.purple, false],
                          [fmt(debt),     C.red,    true],
                          [fmt(affirm),   C.gold,   false],
                          [fmt(cc),       C.red,    false],
                        ].map(([v, c, bold], i) => (
                          <td key={i} style={{ padding: '10px 10px 10px 0', borderBottom: `1px solid ${C.bd}`, fontFamily: 'JetBrains Mono, monospace', fontWeight: bold ? 700 : 400, color: c, fontSize: 13 }}>{v}</td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p style={{ fontSize: 11, color: C.t3, marginTop: 10, fontWeight: 500 }}>Second deal same month: $0 bills pulled — full debt column goes to phase. That's {fmt(2700 - cfg.emergencyBuffer)} on a $9K deal vs {fmt(2700 - cfg.monthlyBills - cfg.emergencyBuffer)} on the first.</p>
          </Card>
        </>)}

        {/* ── PHASES ─────────────────────────────────────────────────────────── */}
        {tab === 'phases' && (<>
          {PHASES.map(ph => {
            const prog = ph.id === 1 ? { current: cfg.phase1Target - totalDebt, target: cfg.phase1Target }
              : ph.id === 2 ? { current: carBalance, target: cfg.phase2Target }
              : { current: aptBalance, target: cfg.phase3Target };
            const isActive = phase === ph.id;
            const isDone   = prog.current >= prog.target;
            return (
              <div key={ph.id} style={{ background: C.sf, border: `2px solid ${isActive ? ph.color + '50' : C.bd}`, borderRadius: 14, padding: 22 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 18 }}>
                  <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                    <div style={{ width: 50, height: 50, borderRadius: 13, background: ph.color + '15', border: `1px solid ${ph.color}30`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 24 }}>{ph.icon}</div>
                    <div>
                      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: ph.color, marginBottom: 4 }}>Phase {ph.id}</p>
                      <p style={{ fontSize: 19, fontWeight: 800, color: C.tx }}>{ph.name}</p>
                      <p style={{ fontSize: 13, color: C.t2, fontWeight: 500, marginTop: 2 }}>{ph.desc}</p>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    {isActive && <div style={{ padding: '4px 12px', background: ph.color + '20', border: `1px solid ${ph.color}40`, borderRadius: 8, color: ph.color, fontSize: 12, fontWeight: 700, marginBottom: 6 }}>ACTIVE</div>}
                    {isDone   && <div style={{ padding: '4px 12px', background: C.green + '20', border: `1px solid ${C.green}40`, borderRadius: 8, color: C.green, fontSize: 12, fontWeight: 700, marginBottom: 6 }}>✓ COMPLETE</div>}
                    <p style={{ fontSize: 26, fontWeight: 900, color: ph.color, fontFamily: 'JetBrains Mono, monospace' }}>{fmt(prog.current)}</p>
                    <p style={{ fontSize: 12, color: C.t3, fontWeight: 500 }}>of {fmt(prog.target)}</p>
                  </div>
                </div>
                <PBar value={prog.current} total={prog.target} color={ph.color} height={10} />
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8, marginBottom: 16 }}>
                  <p style={{ fontSize: 12, fontWeight: 700, color: ph.color }}>{pct(prog.current, prog.target).toFixed(0)}% complete</p>
                  <p style={{ fontSize: 12, color: C.t3, fontWeight: 500 }}>{fmt(Math.max(0, prog.target - prog.current))} remaining</p>
                </div>
                <div style={{ background: C.s3, borderRadius: 10, padding: '14px 16px', border: `1px solid ${C.bd}` }}>
                  {ph.id === 1 && <p style={{ fontSize: 12, color: C.t2, fontWeight: 500, lineHeight: 2 }}>
                    CC: {fmt(ccRemaining)} remaining · Affirm: {fmt(affirmRemaining)} remaining<br />
                    Sequence: Past due → Affirm {fmt(cfg.affirmMinimum)}/deal min → everything left to CC<br />
                    $9K deal → 30% = $2,700 → −{fmt(cfg.monthlyBills)} bills → −{fmt(cfg.emergencyBuffer)} emg = <strong style={{ color: C.red }}>{fmt(2700 - cfg.monthlyBills - cfg.emergencyBuffer)} to debt (first deal of month)</strong><br />
                    Second deal same month → <strong style={{ color: C.red }}>{fmt(2700 - cfg.emergencyBuffer)} to debt</strong> (no bills pulled)
                  </p>}
                  {ph.id === 2 && <p style={{ fontSize: 12, color: C.t2, fontWeight: 500, lineHeight: 2 }}>
                    Target: {fmt(cfg.phase2Target)} down payment · Car budget $15K–$20K<br />
                    Finance remaining ~$5K–$10K · Est. payment $150–$250/month · Insurance ~$200/month<br />
                    $9K deal (first of month) → {fmt(2700 - cfg.monthlyBills - cfg.emergencyBuffer)} to car fund<br />
                    $9K deal (second of month) → {fmt(2700 - cfg.emergencyBuffer)} to car fund
                  </p>}
                  {ph.id === 3 && <p style={{ fontSize: 12, color: C.t2, fontWeight: 500, lineHeight: 2 }}>
                    Target: {fmt(cfg.phase3Target)} move-out capital<br />
                    Deposit $1,500 · First+last $2,600 · Furniture $3,000 · Setup $500 · 2mo buffer $2,600 = $10,200<br />
                    Post move-out monthly burn: $2,855 · Minimum personal income: $3,000/month<br />
                    Needs ~$10K+/mo gross deals to sustain after move-out
                  </p>}
                </div>
              </div>
            );
          })}

          <Card>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: C.t3, marginBottom: 16 }}>12-Month Timeline</p>
            {[
              { period: 'NOW',                       action: 'Clear $1,578 past due from Phase 1 money. Bills first, emergency $200, then past due, then CC principal.', target: 'Next deal', color: C.red },
              { period: 'Month 1–5  (May–Oct 2026)', action: 'Every deal destroys CC. Affirm minimum each deal. $3,500+/month aggressive CC payments.', target: 'Debt-free Oct 26', color: C.gold },
              { period: 'Month 6–8  (Nov 26–Jan 27)', action: 'Debt zeroed. Car fund active. $4,000+/month stacking. $12K in 3 months.', target: 'Car: Jan 27', color: C.gold },
              { period: 'Month 8    (Jan 2027)',      action: 'Buy car. $10K down. Finance $5K–$10K at ~$200/month. Insurance set up at $200/month.', target: 'Car purchased', color: C.green },
              { period: 'Month 8–12 (Feb–May 2027)', action: 'Apt fund. $3,000+/month. $12K in 4 months. Post move-out burn = $2,855/month.', target: 'Move-out May 27', color: C.green },
              { period: 'Month 12+  (May 2027+)',     action: 'Signed lease. Furnished. Fully independent. $2,855/month fixed burn.', target: 'Done', color: C.green },
            ].map((row, i) => (
              <div key={i} style={{ display: 'flex', gap: 14, padding: '14px 0', borderBottom: i < 5 ? `1px solid ${C.bd}` : 'none' }}>
                <div style={{ width: 3, background: row.color, borderRadius: 2, flexShrink: 0 }} />
                <div style={{ flex: 1 }}>
                  <p style={{ fontSize: 12, fontWeight: 700, color: row.color, letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: 4 }}>{row.period}</p>
                  <p style={{ fontSize: 13, color: C.t2, fontWeight: 500, lineHeight: 1.6 }}>{row.action}</p>
                </div>
                <div style={{ padding: '4px 12px', background: row.color + '15', border: `1px solid ${row.color}30`, borderRadius: 8, color: row.color, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap', alignSelf: 'flex-start' }}>{row.target}</div>
              </div>
            ))}
          </Card>
        </>)}

        {/* ── HISTORY ────────────────────────────────────────────────────────── */}
        {tab === 'history' && (<>
          {logs.length === 0
            ? <div style={{ textAlign: 'center', padding: '60px 0', color: C.t3, fontSize: 14, fontWeight: 500 }}>No income logged yet</div>
            : (<>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 12 }}>
                <StatBox label="Total Logged"    value={fmt(totalIncome)}      sub={`${logs.length} entries`}         color={C.blue}   />
                <StatBox label="Total to Debt"   value={fmt(totalDebtPaid)}    sub="CC + Affirm all payments"         color={C.red}    />
                <StatBox label="Bills Paid"       value={fmt(totalBillsPaid)}   sub="Total months of living covered"   color={C.t2}     />
                <StatBox label="Emergency Built" value={fmt(emergencyBalance)} sub={`of ${fmt(cfg.emergencyCap)} cap`} color={C.purple} />
              </div>
              <Card>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr 80px 80px 70px 80px 80px 28px', gap: 8, padding: '0 8px 10px', borderBottom: `1px solid ${C.bd}` }}>
                    {['Date', 'Note', 'Income', 'Bills', 'Emg', 'Debt', 'Phase $', ''].map(h => (
                      <p key={h} style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: C.t3 }}>{h}</p>
                    ))}
                  </div>
                  {[...logs].reverse().map(l => (
                    <div key={l.id} style={{ display: 'grid', gridTemplateColumns: '100px 1fr 80px 80px 70px 80px 80px 28px', gap: 8, alignItems: 'center', padding: '11px 8px', borderBottom: `1px solid ${C.bd}` }}>
                      <p style={{ fontSize: 11, color: C.t3, fontFamily: 'JetBrains Mono, monospace', fontWeight: 600 }}>{l.date}</p>
                      <div>
                        <p style={{ fontSize: 13, color: C.tx, fontWeight: 500 }}>{l.note}</p>
                        {l.billsSkipped && <p style={{ fontSize: 10, color: C.t3, marginTop: 1 }}>Bills already paid this month</p>}
                        {l.clearedPastDue && <p style={{ fontSize: 10, color: C.green, marginTop: 1 }}>✓ Past due cleared</p>}
                        {l.emergencyRerouted && <p style={{ fontSize: 10, color: C.purple, marginTop: 1 }}>Emergency cap hit — redirected to phase</p>}
                      </div>
                      <p style={{ fontSize: 13, fontWeight: 800, color: C.blue,   fontFamily: 'JetBrains Mono, monospace' }}>{fmt(l.amount)}</p>
                      <p style={{ fontSize: 12, color: l.billsSkipped ? C.t3 : C.t2, fontFamily: 'JetBrains Mono, monospace' }}>{l.billsSkipped ? '—' : fmt(l.billsPaid || 0)}</p>
                      <p style={{ fontSize: 12, color: C.purple, fontFamily: 'JetBrains Mono, monospace' }}>{fmt(l.toEmergency || 0)}</p>
                      <p style={{ fontSize: 12, color: C.red,    fontFamily: 'JetBrains Mono, monospace' }}>{fmt(l.debtPaid || 0)}</p>
                      <p style={{ fontSize: 12, fontFamily: 'JetBrains Mono, monospace', color: l.phase === 2 ? C.gold : l.phase === 3 ? C.green : C.t3 }}>
                        {fmt((l.toCar || 0) + (l.toApt || 0))}
                      </p>
                      <button onClick={() => deleteLog(l.id)} style={{ background: 'none', border: 'none', color: C.t3, cursor: 'pointer', fontSize: 16, lineHeight: 1 }}>×</button>
                    </div>
                  ))}
                  <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr 80px 80px 70px 80px 80px 28px', gap: 8, padding: '13px 8px', background: C.blue + '08', borderTop: `1px solid ${C.blue}20` }}>
                    <p /><p style={{ fontSize: 13, fontWeight: 700, color: C.tx }}>TOTALS</p>
                    <p style={{ fontSize: 14, fontWeight: 900, color: C.blue,   fontFamily: 'JetBrains Mono, monospace' }}>{fmt(totalIncome)}</p>
                    <p style={{ fontSize: 13, fontWeight: 700, color: C.t2,    fontFamily: 'JetBrains Mono, monospace' }}>{fmt(totalBillsPaid)}</p>
                    <p style={{ fontSize: 13, fontWeight: 700, color: C.purple, fontFamily: 'JetBrains Mono, monospace' }}>{fmt(emergencyBalance)}</p>
                    <p style={{ fontSize: 13, fontWeight: 700, color: C.red,    fontFamily: 'JetBrains Mono, monospace' }}>{fmt(totalDebtPaid)}</p>
                    <p style={{ fontSize: 13, fontWeight: 700, color: C.t2,    fontFamily: 'JetBrains Mono, monospace' }}>{fmt(carBalance + aptBalance)}</p>
                    <div />
                  </div>
                </div>
              </Card>
            </>)
          }
        </>)}

      </div>
    </div>
  );
}

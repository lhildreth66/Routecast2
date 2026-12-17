/**
 * PropaneUsageScreen — deterministic RV propane planner
 *
 * Answers: "How many nights will my propane last?"
 * All math is client-side. No API calls.
 */

import { Platform } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { furnace, step } from '../../lib/android/propane';
import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
} from 'react-native';
import {
  Tank, Unit, FurnaceMode, ApplianceMode, NEW_TANK, MAX_TANKS,
  tanksTotal, furnaceGal, applianceGal, daysRemaining, toLb,
} from '../../lib/android/propaneCalc';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  calcPropane,
  PropaneInputs,
  PropaneResult,
  PROPANE_BTU_PER_GAL,
  PROPANE_LB_PER_GAL,
  DEFAULT_NIGHT_HOURS,
} from '../hooks/usePropaneUsage';

// ─── Format helpers ───────────────────────────────────────────────────────────
const fmt1 = (n: number) => n.toFixed(1);
const fmt2 = (n: number) => n.toFixed(2);
const pct  = (n: number, total: number) =>
  total > 0 ? Math.round((n / total) * 100) : 0;

// ─── Stepper ─────────────────────────────────────────────────────────────────
const Stepper = ({
  label, onDec, onInc, display,
}: {
  label: string;
  onDec: () => void;
  onInc: () => void;
  display: string;
}) => (
  <View style={s.stepRow}>
    <Text style={s.stepLabel}>{label}</Text>
    <View style={s.stepControls}>
      <TouchableOpacity style={s.stepBtn} onPress={onDec}>
        <Text style={s.stepBtnTxt}>−</Text>
      </TouchableOpacity>
      <Text style={s.stepVal}>{display}</Text>
      <TouchableOpacity style={s.stepBtn} onPress={onInc}>
        <Text style={s.stepBtnTxt}>+</Text>
      </TouchableOpacity>
    </View>
  </View>
);

// ─── Toggle group ─────────────────────────────────────────────────────────────
function ToggleGroup<T extends string>({
  label, options, value, onChange,
}: {
  label: string;
  options: { label: string; value: T }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <View style={s.toggleRow}>
      <Text style={s.stepLabel}>{label}</Text>
      <View style={s.toggleGroup}>
        {options.map(o => (
          <TouchableOpacity
            key={o.value}
            style={[s.toggleOpt, value === o.value && s.toggleOptActive]}
            onPress={() => onChange(o.value)}
          >
            <Text style={[s.toggleOptTxt, value === o.value && s.toggleOptTxtActive]}>
              {o.label}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

// ─── Breakdown bar row ───────────────────────────────────────────────────────
const BreakdownRow = ({
  icon, label, gal, totalGal,
}: { icon: string; label: string; gal: number; totalGal: number }) => {
  const p = pct(gal, totalGal);
  return (
    <View style={s.bkRow}>
      <Text style={s.bkIcon}>{icon}</Text>
      <View style={s.bkBody}>
        <View style={s.bkLabelRow}>
          <Text style={s.bkLabel}>{label}</Text>
          <Text style={s.bkVal}>{fmt2(gal)} gal ({p}%)</Text>
        </View>
        <View style={s.bkBarBg}>
          <View style={[s.bkBarFill, { width: `${p}%` as any }]} />
        </View>
      </View>
    </View>
  );
};

// ─── Android numeric field and appliance inputs ─────────────────────────────
const NumField = ({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) => (
  <View style={s.stepRow}>
    <Text style={s.stepLabel}>{label}</Text>
    <TextInput accessibilityLabel={label} value={value} onChangeText={onChange} keyboardType="decimal-pad"
      style={{ minWidth: 90, color: '#f9fafb', backgroundColor: '#1f2937', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, textAlign: 'center', fontSize: 14 }} />
  </View>
);

function ApplianceInputs({ label, mode, setMode, estimateLabel, btu, setBtu, hours, setHours }: {
  label: string; mode: ApplianceMode; setMode: (m: ApplianceMode) => void; estimateLabel: string;
  btu: string; setBtu: (v: string) => void; hours: string; setHours: (v: string) => void;
}) {
  return (
    <>
      <ToggleGroup<ApplianceMode> label={label} options={[{ label: estimateLabel, value: 'estimate' }, { label: 'BTU × hours', value: 'burner' }]}
        value={mode} onChange={setMode} />
      {mode === 'burner' && (
        <>
          <NumField label={`${label.replace(' propane', '')} BTU per hour`} value={btu} onChange={setBtu} />
          <NumField label={`${label.replace(' propane', '')} burner hours per day`} value={hours} onChange={setHours} />
        </>
      )}
    </>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
const PropaneUsageScreen: React.FC = () => {
  const android = Platform.OS === 'android';
  const insets = useSafeAreaInsets();
  const [heat,setHeat] = useState(true);
  // ── Inputs ──
  const [outsideTempF,    setOutsideTempF]    = useState(35);
  const [nights,          setNights]          = useState(3);
  const [nightHours,      setNightHours]      = useState(DEFAULT_NIGHT_HOURS);
  const [rvLengthFt,      setRvLengthFt]      = useState(28);
  const [people,          setPeople]          = useState(2);
  const [showersPerDay,   setShowersPerDay]   = useState(1);
  const [showerMinutes,    setShowerMinutes]    = useState<'2'|'5'|'8'|'10'>('5');
  const [waterHeaterMode,  setWaterHeaterMode]  = useState<'propane'|'electric'|'both'>('propane');
  const [tankSizeLb,      setTankSizeLb]      = useState(40);
  const [tankFillPct,     setTankFillPct]     = useState(80);
  const [furnaceBTU,      setFurnaceBTU]      = useState(30_000);
  const [mealsPerDay,     setMealsPerDay]     = useState(2);
  const [fridgeMode,      setFridgeMode]      = useState<'propane'|'electric'>('electric');
  const [genHoursPerDay,  setGenHoursPerDay]  = useState(0);
  const [showAssumptions, setShowAssumptions] = useState(false);

  // ── Android: tanks, burner hours and appliance ratings ──
  const [tanks,        setTanks]        = useState<Tank[]>([{ ...NEW_TANK, capacity: '40', percent: '80' }]);
  const [furnaceMode,  setFurnaceMode]  = useState<FurnaceMode>('estimate');
  const [burnerHours,  setBurnerHours]  = useState('');
  const [heatHours,    setHeatHours]    = useState('');
  const [dutyPct,      setDutyPct]      = useState('');
  const [waterMode,    setWaterMode]    = useState<ApplianceMode>('estimate');
  const [waterBtu,     setWaterBtu]     = useState('');
  const [waterHours,   setWaterHours]   = useState('');
  const [stoveMode,    setStoveMode]    = useState<ApplianceMode>('estimate');
  const [stoveBtu,     setStoveBtu]     = useState('');
  const [stoveHours,   setStoveHours]   = useState('');
  const [fridgePMode,  setFridgePMode]  = useState<ApplianceMode>('estimate');
  const [fridgeBtu,    setFridgeBtu]    = useState('');
  const [fridgeHours,  setFridgeHours]  = useState('');

  // ── Live calculation ──
  const inputs: PropaneInputs = {
    outsideTempF, nights, nightHours, rvLengthFt,
    people, showersPerDay, showerMinutes: parseInt(showerMinutes, 10), waterHeaterMode,
    tankSizeLb, tankFillPct,
    furnaceBTU: android ? furnace(heat,furnaceBTU) : furnaceBTU, mealsPerDay, fridgeMode, genHoursPerDay,
  };
  const result: PropaneResult = useMemo(() => calcPropane(inputs), [
    outsideTempF, nights, nightHours, rvLengthFt,
    people, showersPerDay, showerMinutes, waterHeaterMode,
    tankSizeLb, tankFillPct,
    heat, furnaceBTU, mealsPerDay, fridgeMode, genHoursPerDay,
  ]);

  // ── Android daily figures. Estimate modes reuse the existing model's values. ──
  const tankSum = tanksTotal(tanks);
  const bk = result.breakdown;
  const parts = {
    furnace: heat ? furnaceGal(furnaceMode, furnaceBTU, { estimateGal: bk.furnaceGalPerNight, burnerHours, hours: heatHours, dutyPct })
                  : { ok: true as const, gal: 0 },
    water:   waterHeaterMode === 'electric' ? { ok: true as const, gal: 0 }
             : applianceGal('Water heater', waterMode, bk.hotWaterGalPerNight, waterBtu, waterHours),
    stove:   applianceGal('Stove', stoveMode, bk.cookGalPerNight, stoveBtu, stoveHours),
    fridge:  fridgeMode === 'propane' ? applianceGal('Fridge', fridgePMode, bk.fridgeGalPerNight, fridgeBtu, fridgeHours)
             : { ok: true as const, gal: 0 },
    generator: { ok: true as const, gal: bk.genGalPerNight },
  };
  const partErrors = Object.values(parts).filter(x => !x.ok).map(x => (x as { error: string }).error);
  const androidError = !tankSum.ok ? tankSum.error : partErrors[0] || '';
  const gal = (k: keyof typeof parts) => parts[k].ok ? (parts[k] as { gal: number }).gal : 0;
  const galPerDay = androidError ? NaN : gal('furnace') + gal('water') + gal('stove') + gal('fridge') + gal('generator');
  const availableGal = tankSum.ok ? tankSum.availableGal : NaN;
  const daysLeft = daysRemaining(availableGal, galPerDay);
  const updateTank = (i: number, patch: Partial<Tank>) => setTanks(ts => ts.map((t, j) => j === i ? { ...t, ...patch } : t));

  const nightsColor =
    result.nightsRemaining >= nights       ? '#22c55e' :
    result.nightsRemaining >= nights * 0.7 ? '#f59e0b' : '#ef4444';

  const SHOWER_OPTS: { label: string; value: '2'|'5'|'8'|'10' }[] = [
    { label: '2 min',  value: '2'  },
    { label: '5 min',  value: '5'  },
    { label: '8 min',  value: '8'  },
    { label: '10 min', value: '10' },
  ];

  return (
    <ScrollView style={s.root} contentContainerStyle={android ? [s.content,{paddingTop:insets.top+12,paddingBottom:insets.bottom+32}] : s.content} showsVerticalScrollIndicator={false}>

      {android && <TouchableOpacity onPress={()=>router.canGoBack()?router.back():router.replace('/boondockers')}>
        <Text style={{color:'#67e8f9',fontSize:16,paddingVertical:10}}>← Back</Text>
      </TouchableOpacity>}
      {/* Header */}
      <Text style={s.h1}>⛽ Propane Planner</Text>
      <Text style={s.subtitle}>How many nights will my propane last?</Text>

      {/* ── HERO RESULT (Android) ── */}
      {android && (androidError ? (
        <View style={s.heroCard}>
          <Text style={[s.heroLabel, { color: '#f87171' }]}>{androidError}</Text>
          <Text style={s.heroSub}>Results are hidden until this is fixed.</Text>
        </View>
      ) : (
        <View style={s.heroCard}>
          <Text style={[s.heroNights, { color: daysLeft >= nights ? '#22c55e' : daysLeft >= nights * 0.7 ? '#f59e0b' : '#ef4444' }]}>
            {isFinite(daysLeft) ? fmt1(daysLeft) : '∞'}
          </Text>
          <Text style={s.heroLabel}>days remaining (estimate)</Text>
          <Text style={s.heroSub}>{fmt2(galPerDay)} gal/day · {fmt1(toLb(galPerDay))} lb/day</Text>
          <View style={s.heroDivider} />
          <View style={s.heroRow}>
            <View style={s.heroStat}>
              <Text style={s.heroStatVal}>{fmt2(availableGal)}</Text>
              <Text style={s.heroStatLbl}>available gal</Text>
            </View>
            <View style={s.heroStat}>
              <Text style={s.heroStatVal}>{fmt1(toLb(availableGal))}</Text>
              <Text style={s.heroStatLbl}>available lb</Text>
            </View>
            <View style={s.heroStat}>
              <Text style={s.heroStatVal}>{fmt2(galPerDay * nights)}</Text>
              <Text style={s.heroStatLbl}>{nights}-day trip (gal)</Text>
            </View>
          </View>
        </View>
      ))}

      {/* ── HERO RESULT ── */}
      {!android && <>
      <View style={s.heroCard}>
        <Text style={[s.heroNights, { color: nightsColor }]}>
          {isFinite(result.nightsRemaining) ? fmt1(result.nightsRemaining) : '∞'}
        </Text>
        <Text style={s.heroLabel}>nights remaining</Text>
        <Text style={s.heroSub}>
          {fmt2(result.totalGalPerNight)} gal/night · {fmt1(result.totalLbPerNight)} lb/night
        </Text>
        <View style={s.heroDivider} />
        <View style={s.heroRow}>
          <View style={s.heroStat}>
            <Text style={s.heroStatVal}>{fmt2(result.usableGal)}</Text>
            <Text style={s.heroStatLbl}>usable gal</Text>
          </View>
          <View style={s.heroStat}>
            <Text style={s.heroStatVal}>{fmt2(result.totalGalTrip)}</Text>
            <Text style={s.heroStatLbl}>trip needs (gal)</Text>
          </View>
          <View style={s.heroStat}>
            <Text style={s.heroStatVal}>{fmt1(result.totalLbTrip)}</Text>
            <Text style={s.heroStatLbl}>trip needs (lb)</Text>
          </View>
        </View>
      </View>

      {/* ── Low / Typical / High ── */}
      <View style={s.rangeCard}>
        <Text style={s.sectionTitle}>Range (±20%)</Text>
        <View style={s.rangeRow}>
          <View style={s.rangeStat}>
            <Text style={[s.rangeVal, { color: '#22c55e' }]}>{fmt2(result.lowGalPerNight)}</Text>
            <Text style={s.rangeLbl}>LOW gal/night</Text>
          </View>
          <View style={s.rangeStat}>
            <Text style={[s.rangeVal, { color: '#f59e0b' }]}>{fmt2(result.totalGalPerNight)}</Text>
            <Text style={s.rangeLbl}>TYPICAL</Text>
          </View>
          <View style={s.rangeStat}>
            <Text style={[s.rangeVal, { color: '#ef4444' }]}>{fmt2(result.highGalPerNight)}</Text>
            <Text style={s.rangeLbl}>HIGH gal/night</Text>
          </View>
        </View>
      </View>

      </>}

      {android && !androidError && (
        <View style={s.card}>
          <Text style={s.sectionTitle}>📊 Daily use by appliance</Text>
          <BreakdownRow icon="🔥" label="Furnace"      gal={gal('furnace')}   totalGal={galPerDay} />
          <BreakdownRow icon="🚿" label="Water heater" gal={gal('water')}     totalGal={galPerDay} />
          <BreakdownRow icon="🍳" label="Stove"        gal={gal('stove')}     totalGal={galPerDay} />
          <BreakdownRow icon="❄️"  label="Fridge"       gal={gal('fridge')}    totalGal={galPerDay} />
          <BreakdownRow icon="⚡"  label="Generator"    gal={gal('generator')} totalGal={galPerDay} />
          <Text style={s.infoTxt}>
            If the estimates are 20% off: {fmt2(galPerDay * 0.8)}–{fmt2(galPerDay * 1.2)} gal/day.
            Values from burner hours you entered are only as accurate as those hours.
          </Text>
        </View>
      )}

      {/* ── Breakdown ── */}
      {!android && <View style={s.card}>
        <Text style={s.sectionTitle}>📊 Breakdown (per night)</Text>
        <BreakdownRow icon="🔥" label="Furnace"    gal={result.breakdown.furnaceGalPerNight}   totalGal={result.totalGalPerNight} />
        <BreakdownRow icon="🚿" label="Showers"    gal={result.breakdown.hotWaterGalPerNight}  totalGal={result.totalGalPerNight} />
        <BreakdownRow icon="🍳" label="Cooking"    gal={result.breakdown.cookGalPerNight}      totalGal={result.totalGalPerNight} />
        <BreakdownRow icon="❄️"  label="Fridge"     gal={result.breakdown.fridgeGalPerNight}    totalGal={result.totalGalPerNight} />
        <BreakdownRow icon="⚡"  label="Generator"  gal={result.breakdown.genGalPerNight}       totalGal={result.totalGalPerNight} />
      </View>}

      {/* ── INPUTS ── */}

      {/* Trip & Weather */}
      <View style={s.card}>
        <Text style={s.sectionTitle}>🌡️ Trip & Weather</Text>
        <Stepper
          label="Outside temp (°F)"
          display={`${outsideTempF}°F`}
          onDec={() => setOutsideTempF(v => android ? step(v,-5,-100,150) : v - 5)}
          onInc={() => setOutsideTempF(v => android ? step(v,5,-100,150) : v + 5)}
        />
        <Stepper
          label="Trip length (nights)"
          display={String(nights)}
          onDec={() => setNights(v => Math.max(1, v - 1))}
          onInc={() => setNights(v => android ? step(v,1,1,365) : v + 1)}
        />
        <Stepper
          label="Heating hours/night"
          display={String(nightHours)}
          onDec={() => setNightHours(v => Math.max(1, v - 1))}
          onInc={() => setNightHours(v => Math.min(24, v + 1))}
        />
      </View>

      {/* RV */}
      <View style={s.card}>
        <Text style={s.sectionTitle}>🚐 RV</Text>
        <Stepper
          label="RV length (ft)"
          display={`${rvLengthFt} ft`}
          onDec={() => setRvLengthFt(v => Math.max(10, v - 1))}
          onInc={() => setRvLengthFt(v => android ? step(v,1,10,100) : v + 1)}
        />
        {android && <TouchableOpacity accessibilityRole="switch" accessibilityState={{checked:heat}} onPress={()=>setHeat(!heat)}>
          <Text style={{color:'#67e8f9',paddingVertical:12}}>Furnace {heat?'on':'off'} · tap to turn {heat?'off':'on'}</Text>
        </TouchableOpacity>}
        {heat && <Stepper
          label="Furnace output"
          display={`${(furnaceBTU / 1000).toFixed(0)}k BTU`}
          onDec={() => setFurnaceBTU(v => Math.max(10_000, v - 5_000))}
          onInc={() => setFurnaceBTU(v => android ? step(v,5000,10000,100000) : v + 5_000)}
        />}
        {android && heat && (
          <>
            <ToggleGroup<FurnaceMode>
              label="Furnace use"
              options={[
                { label: 'Estimate', value: 'estimate' },
                { label: 'Burner hours', value: 'burner' },
                { label: 'Hours × duty', value: 'duty' },
              ]}
              value={furnaceMode}
              onChange={setFurnaceMode}
            />
            {furnaceMode === 'burner' && (
              <NumField label="Burner hours per day" value={burnerHours} onChange={setBurnerHours} />
            )}
            {furnaceMode === 'duty' && (
              <>
                <NumField label="Heating hours per day" value={heatHours} onChange={setHeatHours} />
                <NumField label="Duty cycle (% of that time burning)" value={dutyPct} onChange={setDutyPct} />
              </>
            )}
          </>
        )}
        {(!android || furnaceMode === 'estimate' || !heat) && (
        <View style={s.infoRow}>
          <Ionicons name="information-circle-outline" size={14} color="#6b7280" />
          <Text style={s.infoTxt}>
            {android ? 'Estimated duty cycle' : 'Calculated duty cycle'}: {heat ? Math.round(result.effectiveDuty * 100) : 0}% (temp {outsideTempF}°F, length {rvLengthFt} ft{android ? `, ${nightHours} heating hrs` : ''})
          </Text>
        </View>
        )}
      </View>

      {/* People & Showers */}
      <View style={s.card}>
        <Text style={s.sectionTitle}>👥 People & Showers</Text>
        <Stepper
          label="People"
          display={String(people)}
          onDec={() => setPeople(v => Math.max(1, v - 1))}
          onInc={() => setPeople(v => android ? step(v,1,1,100) : v + 1)}
        />
        <Stepper
          label="Showers / person / day"
          display={fmt1(showersPerDay)}
          onDec={() => setShowersPerDay(v => Math.max(0, parseFloat(fmt1(v - 0.5))))}
          onInc={() => setShowersPerDay(v => android ? step(v,0.5,0,24) : parseFloat(fmt1(v + 0.5)))}
        />
        <ToggleGroup
          label="Shower duration"
          options={SHOWER_OPTS}
          value={showerMinutes}
          onChange={v => setShowerMinutes(v)}
        />
        <ToggleGroup
          label="Water heater"
          options={[
            { label: 'Propane',  value: 'propane'  },
            { label: 'Electric', value: 'electric' },
            { label: 'Both',     value: 'both'     },
          ]}
          value={waterHeaterMode}
          onChange={v => setWaterHeaterMode(v)}
        />
        {waterHeaterMode !== 'propane' && (
          <View style={s.infoRow}>
            <Ionicons name="information-circle-outline" size={14} color="#6b7280" />
            <Text style={s.infoTxt}>
              {waterHeaterMode === 'electric'
                ? 'On hookups with electric water heater? Showers use 0 propane.'
                : 'Half your hot water from electric, half from propane.'}
            </Text>
          </View>
        )}
        {android && waterHeaterMode !== 'electric' && (
          <ApplianceInputs label="Water heater propane" mode={waterMode} setMode={setWaterMode} estimateLabel="From showers"
            btu={waterBtu} setBtu={setWaterBtu} hours={waterHours} setHours={setWaterHours} />
        )}
      </View>

      {/* Tank */}
      <View style={s.card}>
        <Text style={s.sectionTitle}>🛢️ Propane {android ? 'Tanks' : 'Tank'}</Text>
        {android && tanks.map((t, i) => (
          <View key={i} style={{ marginBottom: 12, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: '#1f2937' }}>
            <View style={s.stepRow}>
              <Text style={[s.stepLabel, { fontWeight: '600' }]}>Tank {i + 1}</Text>
              {tanks.length > 1 && (
                <TouchableOpacity onPress={() => setTanks(ts => ts.filter((_, j) => j !== i))} accessibilityLabel={`Remove tank ${i + 1}`}>
                  <Text style={{ color: '#f87171' }}>Remove</Text>
                </TouchableOpacity>
              )}
            </View>
            <NumField label={`Tank ${i + 1} capacity`} value={t.capacity} onChange={v => updateTank(i, { capacity: v })} />
            <ToggleGroup<Unit> label="Capacity unit" options={[{ label: 'lb', value: 'lb' }, { label: 'gal', value: 'gal' }]}
              value={t.capUnit} onChange={v => updateTank(i, { capUnit: v })} />
            <ToggleGroup<'percent' | 'amount'> label="How full" options={[{ label: 'Fill %', value: 'percent' }, { label: 'Amount on hand', value: 'amount' }]}
              value={t.mode} onChange={v => updateTank(i, { mode: v })} />
            {t.mode === 'percent' ? (
              <NumField label={`Tank ${i + 1} fill level (%)`} value={t.percent} onChange={v => updateTank(i, { percent: v })} />
            ) : (
              <>
                <NumField label={`Tank ${i + 1} propane on hand`} value={t.amount} onChange={v => updateTank(i, { amount: v })} />
                <ToggleGroup<Unit> label="On-hand unit" options={[{ label: 'lb', value: 'lb' }, { label: 'gal', value: 'gal' }]}
                  value={t.amountUnit} onChange={v => updateTank(i, { amountUnit: v })} />
              </>
            )}
          </View>
        ))}
        {android && tanks.length < MAX_TANKS && (
          <TouchableOpacity onPress={() => setTanks(ts => [...ts, { ...NEW_TANK }])} accessibilityLabel="Add tank">
            <Text style={{ color: '#67e8f9', paddingVertical: 8 }}>+ Add tank</Text>
          </TouchableOpacity>
        )}
        {android && tankSum.ok && (
          <Text style={s.infoTxt}>
            Available: {fmt2(tankSum.availableGal)} gal ({fmt1(toLb(tankSum.availableGal))} lb) of {fmt2(tankSum.capacityGal)} gal capacity.
            Fill % is a share of each tank's stated capacity; tank gauges are approximate.
          </Text>
        )}
        {!android && <>
        <Stepper
          label="Tank size (lb)"
          display={`${tankSizeLb} lb  (${fmt2(tankSizeLb / PROPANE_LB_PER_GAL)} gal)`}
          onDec={() => setTankSizeLb(v => Math.max(5, v - 5))}
          onInc={() => setTankSizeLb(v => android ? step(v,5,5,1000) : v + 5)}
        />
        <Stepper
          label="Current fill level"
          display={`${tankFillPct}%`}
          onDec={() => setTankFillPct(v => Math.max(0, v - 5))}
          onInc={() => setTankFillPct(v => Math.min(100, v + 5))}
        />
        </>}
      </View>

      {/* Appliances */}
      <View style={s.card}>
        <Text style={s.sectionTitle}>🔌 Appliances</Text>
        <Stepper
          label="Meals cooked / day"
          display={String(mealsPerDay)}
          onDec={() => setMealsPerDay(v => Math.max(0, v - 1))}
          onInc={() => setMealsPerDay(v => Math.min(5, v + 1))}
        />
        {android && (
          <ApplianceInputs label="Stove propane" mode={stoveMode} setMode={setStoveMode} estimateLabel="From meals"
            btu={stoveBtu} setBtu={setStoveBtu} hours={stoveHours} setHours={setStoveHours} />
        )}
        <ToggleGroup
          label="Fridge runs on"
          options={[
            { label: 'Electric', value: 'electric' },
            { label: 'Propane',  value: 'propane'  },
          ]}
          value={fridgeMode}
          onChange={v => setFridgeMode(v)}
        />
        {android && fridgeMode === 'propane' && (
          <ApplianceInputs label="Fridge propane" mode={fridgePMode} setMode={setFridgePMode} estimateLabel="0.20 gal/day"
            btu={fridgeBtu} setBtu={setFridgeBtu} hours={fridgeHours} setHours={setFridgeHours} />
        )}
        <Stepper
          label="Generator (propane) hrs/day"
          display={String(genHoursPerDay)}
          onDec={() => setGenHoursPerDay(v => Math.max(0, v - 1))}
          onInc={() => setGenHoursPerDay(v => Math.min(8, v + 1))}
        />
      </View>

      {/* Assumptions accordion */}
      <TouchableOpacity
        style={s.accordionHeader}
        onPress={() => setShowAssumptions(v => !v)}
        activeOpacity={0.7}
      >
        <Text style={s.accordionTitle}>Assumptions & Constants</Text>
        <Ionicons
          name={showAssumptions ? 'chevron-up' : 'chevron-down'}
          size={16}
          color="#9ca3af"
        />
      </TouchableOpacity>
      {showAssumptions && (
        <View style={s.accordionBody}>
          {([
            ['PROPANE_BTU_PER_GAL',       '91,500 BTU/gal'],
            ['PROPANE_LB_PER_GAL',        '4.2 lb/gal'],
            ['HOT_WATER_BTU_PER_GAL_60F', '500 BTU/gal  (8.34 lb/gal × 60°F rise)'],
            ['DEFAULT_SHOWER_GPM',        '2.0 gal/min'],
            ['DEFAULT_HOT_MIX',           '60% hot water ratio'],
            ['MAX_DUTY_CYCLE',            '90%'],
            ['Cook propane',              '0.10 gal/meal'],
            ['Fridge (propane mode)',      '0.20 gal/day'],
            ['Generator (propane)',        '0.40 gal/hr'],
            ['Water heater (electric)',     '0% propane for showers'],
            ['Water heater (both)',         '50% propane for showers'],
            ...(android ? [
              ['Burner-hour inputs',        'BTU/hr × hours ÷ 91,500 = gal'],
              ['Estimate modes',            'Use the values above'],
              ['Days remaining',            'Available gal ÷ gal per day'],
            ] : []),
          ] as [string, string][]).map(([k, v]) => (
            <View key={k} style={s.assumRow}>
              <Text style={s.assumKey}>{k}</Text>
              <Text style={s.assumVal}>{v}</Text>
            </View>
          ))}
        </View>
      )}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
};

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = StyleSheet.create({
  root:    { flex: 1, backgroundColor: '#0a0a0a' },
  content: { paddingHorizontal: 16, paddingTop: 20, paddingBottom: 40 },

  h1:       { fontSize: 26, fontWeight: '700', color: '#f9fafb', marginBottom: 4 },
  subtitle: { fontSize: 13, color: '#6b7280', marginBottom: 20 },

  // Hero
  heroCard: {
    backgroundColor: '#111827', borderRadius: 16, padding: 20,
    alignItems: 'center', marginBottom: 12,
    borderWidth: 1, borderColor: '#1f2937',
  },
  heroNights:  { fontSize: 64, fontWeight: '800', lineHeight: 72 },
  heroLabel:   { fontSize: 16, color: '#9ca3af', marginBottom: 4 },
  heroSub:     { fontSize: 13, color: '#6b7280', marginBottom: 12 },
  heroDivider: { width: '100%', height: 1, backgroundColor: '#1f2937', marginBottom: 12 },
  heroRow:     { flexDirection: 'row', gap: 24 },
  heroStat:    { alignItems: 'center' },
  heroStatVal: { fontSize: 18, fontWeight: '700', color: '#f3f4f6' },
  heroStatLbl: { fontSize: 10, color: '#6b7280', marginTop: 2 },

  // Range
  rangeCard: {
    backgroundColor: '#111827', borderRadius: 12, padding: 16,
    marginBottom: 12, borderWidth: 1, borderColor: '#1f2937',
  },
  rangeRow:  { flexDirection: 'row', justifyContent: 'space-around', marginTop: 8 },
  rangeStat: { alignItems: 'center' },
  rangeVal:  { fontSize: 20, fontWeight: '700' },
  rangeLbl:  { fontSize: 10, color: '#6b7280', marginTop: 2 },

  // Generic card
  card: {
    backgroundColor: '#111827', borderRadius: 12, padding: 16,
    marginBottom: 12, borderWidth: 1, borderColor: '#1f2937',
  },
  sectionTitle: { fontSize: 14, fontWeight: '600', color: '#e5e7eb', marginBottom: 12 },

  // Stepper
  stepRow:     { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  stepLabel:   { fontSize: 13, color: '#d1d5db', flex: 1, flexShrink: 1, paddingRight: 8 },
  stepControls:{ flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepBtn:     { width: 34, height: 34, borderRadius: 8, backgroundColor: '#1f2937', justifyContent: 'center', alignItems: 'center' },
  stepBtnTxt:  { color: '#f9fafb', fontSize: 20, fontWeight: '600', lineHeight: 24 },
  stepVal:     { minWidth: 90, textAlign: 'center', fontSize: 13, fontWeight: '600', color: '#f9fafb' },

  // Toggle
  toggleRow:         { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  toggleGroup:       { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  toggleOpt:         { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: '#1f2937', borderWidth: 1, borderColor: '#374151' },
  toggleOptActive:   { backgroundColor: '#22c55e', borderColor: '#22c55e' },
  toggleOptTxt:      { fontSize: 12, color: '#9ca3af', fontWeight: '500' },
  toggleOptTxtActive:{ color: '#fff' },

  // Info row
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  infoTxt: { fontSize: 11, color: '#6b7280', flex: 1 },

  // Breakdown
  bkRow:     { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10 },
  bkIcon:    { fontSize: 18, width: 24, textAlign: 'center' },
  bkBody:    { flex: 1 },
  bkLabelRow:{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 3 },
  bkLabel:   { fontSize: 12, color: '#d1d5db', fontWeight: '500' },
  bkVal:     { fontSize: 12, color: '#9ca3af' },
  bkBarBg:   { height: 6, backgroundColor: '#1f2937', borderRadius: 3, overflow: 'hidden' },
  bkBarFill: { height: 6, backgroundColor: '#22c55e', borderRadius: 3 },

  // Accordion
  accordionHeader: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    backgroundColor: '#111827', borderRadius: 12, padding: 16,
    marginBottom: 2, borderWidth: 1, borderColor: '#1f2937',
  },
  accordionTitle: { fontSize: 13, fontWeight: '500', color: '#9ca3af' },
  accordionBody:  {
    backgroundColor: '#0f172a', borderRadius: 12, padding: 16,
    marginBottom: 12, borderWidth: 1, borderColor: '#1f2937',
  },
  assumRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: '#1f2937' },
  assumKey: { fontSize: 11, color: '#9ca3af', flex: 1 },
  assumVal: { fontSize: 11, color: '#6b7280', flexShrink: 0, textAlign: 'right', marginLeft: 8 },
});

export default PropaneUsageScreen;

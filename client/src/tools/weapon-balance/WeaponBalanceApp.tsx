import { useEffect, useMemo, useState } from "react";
import { WEAPONS, type WeaponId } from "../../../../shared/gameConfig.js";
import {
  buildDamageCurve,
  calculateWeaponMetrics,
  classifyBalance,
  DEFAULT_ANALYSIS_SETTINGS,
  median,
  simulatePelletPattern,
  WEAPON_IDS,
  type BalanceStatus,
  type WeaponAnalysisSettings,
  type WeaponMetrics
} from "./analysis.js";
import "./weapon-balance.css";

const WEAPON_COLORS: Record<WeaponId, string> = {
  assaultRifle: "#f07835",
  sniper: "#65bde5",
  shotgun: "#e58bb5",
  smg: "#77d6aa",
  pistol: "#a7aeb9"
};

const WEAPON_ROLES: Record<WeaponId, string> = {
  assaultRifle: "ALL-ROUND / MID RANGE",
  sniper: "PRECISION / LONG RANGE",
  shotgun: "BREACH / CLOSE RANGE",
  smg: "MOBILITY / CLOSE-MID",
  pistol: "SIDEARM / BACKUP"
};

function formatMs(value: number | null): string {
  if (value === null) return "OUT OF RANGE";
  return (value / 1000).toFixed(2) + "s";
}

function formatNumber(value: number, decimals = 1): string {
  return Number.isFinite(value) ? value.toFixed(decimals) : "—";
}

function statusClass(status: BalanceStatus): string {
  if (status === "OVERPOWERED") return "wb-status wb-status-hot";
  if (status === "UNDERPOWERED") return "wb-status wb-status-low";
  if (status === "OUT OF RANGE") return "wb-status wb-status-muted";
  return "wb-status wb-status-even";
}

function csvCell(value: string | number | boolean | null): string {
  const raw = value === null ? "" : String(value);
  return '"' + raw.replace(/"/g, '""') + '"';
}

function createReport(
  targetHealth: number,
  distance: number,
  settings: WeaponAnalysisSettings,
  rows: Array<{ id: WeaponId; metrics: WeaponMetrics; status: BalanceStatus }>
) {
  return {
    report: "SHOTCLASH WEAPON BALANCE",
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: "shared/gameConfig.ts",
    productionConfigurationModified: false,
    model: {
      targetHealth,
      distance,
      distanceUnit: "world units",
      falloffEnabled: settings.falloffEnabled,
      falloffStartRatio: settings.falloffStartRatio,
      minimumDamageRatio: settings.minimumDamageRatio,
      simulatedHeadshotMultiplier: settings.headshotMultiplier,
      targetRadius: settings.targetRadius,
      balanceClassification: "TTK relative to the median in-range weapon at the selected health and distance; 20% thresholds."
    },
    assumptions: [
      "Damage and fire timing are read from the shared weapon configuration.",
      "Shotgun per-shot damage assumes every pellet hits; the pellet lab separately estimates spread hits.",
      "The current server uses a single spherical hitbox and does not implement headshot zones or damage multipliers.",
      "The current server has a hard configured range limit and no damage falloff. Falloff and headshot values are optional analysis-only scenarios.",
      "TTK starts at the first shot at time zero and includes reloads only when a kill requires shots beyond a magazine."
    ],
    weapons: rows.map(({ id, metrics, status }) => ({
      id,
      label: metrics.label,
      role: WEAPON_ROLES[id],
      status,
      configuredDamagePerPellet: WEAPONS[id].damage,
      pelletsPerTrigger: metrics.pellets,
      bodyDamagePerTrigger: metrics.bodyDamagePerShot,
      simulatedHeadDamagePerTrigger: metrics.headDamagePerShot,
      bodyDps: metrics.bodyDps,
      sustainedBodyDps: metrics.sustainedBodyDps,
      bodyShotsToKill: metrics.bodyShotsToKill,
      bodyTtkMs: metrics.bodyTtkMs,
      headShotsToKill: metrics.headShotsToKill,
      headTtkMs: metrics.headTtkMs,
      magazineSize: metrics.magazineSize,
      magazineDamage: metrics.magazineDamage,
      potentialKillsPerMagazine: metrics.potentialKillsPerMagazine,
      reloadMs: metrics.reloadMs,
      reloadDowntimePercent: metrics.reloadDowntimePercent,
      effectiveRange: metrics.effectiveRange,
      isInRange: metrics.isInRange
    }))
  };
}

export default function WeaponBalanceApp() {
  const [targetHealth, setTargetHealth] = useState(100);
  const [distance, setDistance] = useState(18);
  const [settings, setSettings] = useState<WeaponAnalysisSettings>({ ...DEFAULT_ANALYSIS_SETTINGS });
  const [weaponA, setWeaponA] = useState<WeaponId>("assaultRifle");
  const [weaponB, setWeaponB] = useState<WeaponId>("sniper");

  useEffect(() => {
    document.documentElement.classList.add("weapon-balance-mode");
    document.body.classList.add("weapon-balance-mode");
    return () => {
      document.documentElement.classList.remove("weapon-balance-mode");
      document.body.classList.remove("weapon-balance-mode");
    };
  }, []);

  const allMetrics = useMemo(() => Object.fromEntries(
    WEAPON_IDS.map((id) => [id, calculateWeaponMetrics(WEAPONS[id], targetHealth, distance, settings)])
  ) as Record<WeaponId, WeaponMetrics>, [targetHealth, distance, settings]);

  const medianTtk = median(WEAPON_IDS
    .map((id) => allMetrics[id].bodyTtkMs)
    .filter((value): value is number => value !== null));

  const rows = WEAPON_IDS.map((id) => ({
    id,
    metrics: allMetrics[id],
    status: classifyBalance(allMetrics[id], medianTtk)
  }));

  const metricsA = allMetrics[weaponA];
  const metricsB = allMetrics[weaponB];
  const maxDps = Math.max(1, ...rows.map((row) => row.metrics.bodyDps));
  const maxRange = Math.max(...WEAPON_IDS.map((id) => WEAPONS[id].range));
  const maxShotDamage = Math.max(100, ...WEAPON_IDS.map((id) => WEAPONS[id].damage * WEAPONS[id].pellets));
  const shotgunPattern = useMemo(
    () => simulatePelletPattern(WEAPONS.shotgun, distance, settings.targetRadius),
    [distance, settings.targetRadius]
  );
  const pelletHits = shotgunPattern.filter((point) => point.hit).length;
  const plotRadius = Math.max(
    settings.targetRadius * 1.25,
    Math.tan(WEAPONS.shotgun.spread / 2) * Math.max(distance, 1) * Math.SQRT2 * 1.15,
    0.5
  );
  const plotScale = 88 / plotRadius;
  const chartWidth = 760;
  const chartHeight = 270;
  const chartLeft = 48;
  const chartRight = 18;
  const chartTop = 20;
  const chartBottom = 42;
  const chartInnerWidth = chartWidth - chartLeft - chartRight;
  const chartInnerHeight = chartHeight - chartTop - chartBottom;
  const comparisonDelta = metricsA.bodyTtkMs !== null && metricsB.bodyTtkMs !== null
    ? metricsA.bodyTtkMs - metricsB.bodyTtkMs
    : null;

  const updateSettings = (patch: Partial<WeaponAnalysisSettings>): void => {
    setSettings((current) => ({ ...current, ...patch }));
  };

  const downloadReport = (format: "json" | "csv"): void => {
    const report = createReport(targetHealth, distance, settings, rows);
    let content: string;
    let mime: string;
    if (format === "json") {
      content = JSON.stringify(report, null, 2);
      mime = "application/json";
    } else {
      const headers = [
        "weapon_id", "weapon", "balance_status", "damage_per_pellet", "pellets_per_trigger",
        "body_damage_per_trigger", "simulated_head_damage_per_trigger", "body_dps",
        "sustained_body_dps", "body_shots_to_kill", "body_ttk_ms", "head_shots_to_kill",
        "head_ttk_ms", "magazine_size", "magazine_damage", "potential_kills_per_magazine",
        "reload_ms", "reload_downtime_percent", "effective_range", "in_range"
      ];
      const values = rows.map(({ id, metrics, status }) => [
        id, metrics.label, status, WEAPONS[id].damage, metrics.pellets, metrics.bodyDamagePerShot,
        metrics.headDamagePerShot, metrics.bodyDps, metrics.sustainedBodyDps,
        metrics.bodyShotsToKill, metrics.bodyTtkMs, metrics.headShotsToKill, metrics.headTtkMs,
        metrics.magazineSize, metrics.magazineDamage, metrics.potentialKillsPerMagazine,
        metrics.reloadMs, metrics.reloadDowntimePercent, metrics.effectiveRange, metrics.isInRange
      ]);
      content = [headers, ...values].map((line) => line.map((value) => csvCell(value as string | number | boolean | null)).join(",")).join("\n");
      mime = "text/csv;charset=utf-8";
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "shotclash-weapon-balance-" + new Date().toISOString().slice(0, 10) + "." + format;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <main className="wb-root">
      <div className="wb-grid" aria-hidden="true" />
      <header className="wb-topbar">
        <a className="wb-wordmark" href="/"><span className="wb-mark">SC</span> SHOT<span>CLASH</span></a>
        <div className="wb-top-actions">
          <span className="wb-readonly"><i /> READ-ONLY ANALYSIS</span>
          <a href="https://github.com/mridulsharma-se/SHOTCLASH" target="_blank" rel="noreferrer">SOURCE ↗</a>
          <a className="wb-back" href="/">BACK TO GAME <b>↗</b></a>
        </div>
      </header>

      <div className="wb-content">
        <section className="wb-hero">
          <div>
            <div className="wb-eyebrow"><span /> ARMORY INTELLIGENCE / 001</div>
            <h1>WEAPON <em>BALANCE</em></h1>
            <p>Model damage, kill timing and weapon matchups against the live shared configuration. Every result is a simulation — nothing here writes back to the game.</p>
          </div>
          <div className="wb-hero-stamp"><b>SC / LAB</b><span>COMBAT SYSTEMS</span><strong>01—05</strong></div>
        </section>

        <section className="wb-control-panel" aria-label="Simulation settings">
          <div className="wb-panel-heading"><div><span className="wb-section-index">01 / SCENARIO</span><h2>SIMULATION PARAMETERS</h2></div><span className="wb-source-note">SOURCE: shared/gameConfig.ts</span></div>
          <div className="wb-controls">
            <label className="wb-control">
              <span>TARGET HEALTH <b>{targetHealth} HP</b></span>
              <input type="range" min="50" max="250" step="10" value={targetHealth} onChange={(event) => setTargetHealth(Number(event.target.value))} />
              <small>Target durability</small>
            </label>
            <label className="wb-control">
              <span>ENGAGEMENT DISTANCE <b>{distance} u</b></span>
              <input type="range" min="0" max={maxRange} step="1" value={distance} onChange={(event) => setDistance(Number(event.target.value))} />
              <small>World units from target</small>
            </label>
            <label className="wb-control">
              <span>HEADSHOT MULTIPLIER <b>{settings.headshotMultiplier.toFixed(2)}×</b></span>
              <input type="range" min="1" max="2.5" step="0.05" value={settings.headshotMultiplier} onChange={(event) => updateSettings({ headshotMultiplier: Number(event.target.value) })} />
              <small>Hypothetical hit-zone model</small>
            </label>
            <div className="wb-falloff-control">
              <label className="wb-toggle"><input type="checkbox" checked={settings.falloffEnabled} onChange={(event) => updateSettings({ falloffEnabled: event.target.checked })} /><span className="wb-toggle-track" /><span>SIMULATE DAMAGE FALLOFF</span></label>
              {settings.falloffEnabled ? (
                <div className="wb-falloff-options">
                  <label>START <b>{Math.round(settings.falloffStartRatio * 100)}% range</b><input type="range" min="0.5" max="0.9" step="0.05" value={settings.falloffStartRatio} onChange={(event) => updateSettings({ falloffStartRatio: Number(event.target.value) })} /></label>
                  <label>MIN DAMAGE <b>{Math.round(settings.minimumDamageRatio * 100)}%</b><input type="range" min="0.2" max="0.8" step="0.05" value={settings.minimumDamageRatio} onChange={(event) => updateSettings({ minimumDamageRatio: Number(event.target.value) })} /></label>
                </div>
              ) : (
                <small>Off — matches the current hard range cap.</small>
              )}
            </div>
          </div>
          <p className="wb-assumption"><b>MODEL NOTE</b> The current server has no headshot zones or damage falloff. Those controls are hypothetical balance scenarios only; disable them to model current runtime damage.</p>
        </section>

        <section className="wb-section">
          <div className="wb-panel-heading"><div><span className="wb-section-index">02 / MATCHUP</span><h2>WEAPON VS WEAPON</h2></div><span className="wb-source-note">LIVE SCENARIO · {targetHealth} HP / {distance} U</span></div>
          <div className="wb-matchup">
            {[{ side: "A", id: weaponA, set: setWeaponA, metrics: metricsA }, { side: "B", id: weaponB, set: setWeaponB, metrics: metricsB }].map((item) => (
              <article className="wb-weapon-card" key={item.side} style={{ borderTopColor: WEAPON_COLORS[item.id] }}>
                <div className="wb-card-top"><span>WEAPON {item.side}</span><span className="wb-card-dot" style={{ background: WEAPON_COLORS[item.id] }} /></div>
                <select aria-label={"Select weapon " + item.side} value={item.id} onChange={(event) => item.set(event.target.value as WeaponId)}>
                  {WEAPON_IDS.map((id) => <option key={id} value={id}>{WEAPONS[id].label}</option>)}
                </select>
                <p className="wb-role">{WEAPON_ROLES[item.id]}</p>
                <div className="wb-primary-stat"><strong>{formatMs(item.metrics.bodyTtkMs)}</strong><span>BODY-SHOT TTK</span></div>
                <div className="wb-card-stats">
                  <div><span>DAMAGE / TRIGGER</span><b>{formatNumber(item.metrics.bodyDamagePerShot, 0)}</b></div>
                  <div><span>SHOTS TO KILL</span><b>{item.metrics.bodyShotsToKill ?? "—"}</b></div>
                  <div><span>BURST DPS</span><b>{formatNumber(item.metrics.bodyDps)}</b></div>
                  <div><span>MAG DAMAGE</span><b>{formatNumber(item.metrics.magazineDamage, 0)}</b></div>
                </div>
                <div className="wb-headshot-line"><span>SIMULATED HEADSHOT</span><b>{item.metrics.headShotsToKill ?? "—"} shots · {formatMs(item.metrics.headTtkMs)}</b></div>
              </article>
            ))}
          </div>
          <div className="wb-matchup-verdict">
            <span className="wb-verdict-label">MATCHUP READOUT</span>
            {comparisonDelta === null
              ? <strong>One or both weapons are outside their configured range.</strong>
              : comparisonDelta === 0
                ? <strong>Both weapons have the same theoretical body-shot TTK.</strong>
                : <strong>{comparisonDelta < 0 ? WEAPONS[weaponA].label : WEAPONS[weaponB].label} reaches the kill {Math.abs(comparisonDelta / 1000).toFixed(2)}s sooner.</strong>}
            <small>TTK assumes perfect hits and begins with the first shot at time zero. Shotgun trigger damage assumes all pellets connect.</small>
          </div>
        </section>

        <section className="wb-section">
          <div className="wb-panel-heading"><div><span className="wb-section-index">03 / BALANCE</span><h2>WEAPON PERFORMANCE MATRIX</h2></div><span className="wb-source-note">RELATIVE TTK · MEDIAN {formatMs(medianTtk)}</span></div>
          <div className="wb-table-wrap">
            <table className="wb-table">
              <thead><tr><th>WEAPON / ROLE</th><th>BODY DPS</th><th>SHOTS TO KILL</th><th>BODY TTK</th><th>MAG EFFICIENCY</th><th>RELOAD DOWNTIME</th><th>RANGE</th><th>ASSESSMENT</th></tr></thead>
              <tbody>
                {rows.map(({ id, metrics, status }) => (
                  <tr key={id}>
                    <td><div className="wb-table-weapon"><i style={{ background: WEAPON_COLORS[id] }} /><span><b>{metrics.label}</b><small>{WEAPON_ROLES[id]}</small></span></div></td>
                    <td><div className="wb-dps-cell"><b>{formatNumber(metrics.bodyDps)}</b><span><i style={{ width: (metrics.bodyDps / maxDps * 100) + "%", background: WEAPON_COLORS[id] }} /></span></div></td>
                    <td>{metrics.bodyShotsToKill ?? "—"}</td>
                    <td>{formatMs(metrics.bodyTtkMs)}</td>
                    <td><b>{formatNumber(metrics.potentialKillsPerMagazine, 2)}×</b><small className="wb-subvalue">{formatNumber(metrics.magazineDamage, 0)} dmg</small></td>
                    <td>{formatNumber(metrics.reloadDowntimePercent)}%</td>
                    <td>{metrics.effectiveRange} u</td>
                    <td><span className={statusClass(status)}>{status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="wb-table-note">Assessment compares body-shot TTK against the median of in-range weapons at the selected health and distance. More than 20% faster is flagged overpowered; more than 20% slower is flagged underpowered. It is a diagnostic, not an automatic balance verdict.</p>
        </section>

        <section className="wb-section">
          <div className="wb-panel-heading"><div><span className="wb-section-index">04 / RANGE MODEL</span><h2>DAMAGE FALLOFF SIMULATION</h2></div><span className="wb-source-note">{settings.falloffEnabled ? "HYPOTHETICAL LINEAR FALLOFF" : "CURRENT CONFIG · NO FALLOFF"}</span></div>
          <div className="wb-chart-card">
            <div className="wb-chart-legend">
              {WEAPON_IDS.map((id) => <span key={id}><i style={{ background: WEAPON_COLORS[id] }} />{WEAPONS[id].label}</span>)}
            </div>
            <div className="wb-chart-scroll">
              <svg className="wb-chart" viewBox={"0 0 " + chartWidth + " " + chartHeight} role="img" aria-label="Damage per trigger versus distance for all five weapons">
                {[0, 25, 50, 75, 100].map((tick) => {
                  const y = chartTop + chartInnerHeight - tick / maxShotDamage * chartInnerHeight;
                  return <g key={tick}><line x1={chartLeft} x2={chartWidth - chartRight} y1={y} y2={y} className="wb-chart-gridline" /><text x={chartLeft - 10} y={y + 4} textAnchor="end" className="wb-chart-label">{tick}</text></g>;
                })}
                {[0, 45, 90, 135, 180].map((tick) => {
                  const x = chartLeft + tick / maxRange * chartInnerWidth;
                  return <g key={tick}><line x1={x} x2={x} y1={chartTop} y2={chartTop + chartInnerHeight} className="wb-chart-gridline wb-chart-gridline-vertical" /><text x={x} y={chartHeight - 13} textAnchor="middle" className="wb-chart-label">{tick}</text></g>;
                })}
                {WEAPON_IDS.map((id) => {
                  const points = buildDamageCurve(WEAPONS[id], settings, maxRange).map((point) => {
                    const x = chartLeft + point.distance / maxRange * chartInnerWidth;
                    const y = chartTop + chartInnerHeight - point.damage / maxShotDamage * chartInnerHeight;
                    return x.toFixed(1) + "," + y.toFixed(1);
                  }).join(" ");
                  return <polyline key={id} points={points} fill="none" stroke={WEAPON_COLORS[id]} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />;
                })}
                <text x={chartLeft} y={12} className="wb-chart-axis-title">DAMAGE / TRIGGER</text>
                <text x={chartWidth - chartRight} y={chartHeight - 1} textAnchor="end" className="wb-chart-axis-title">DISTANCE (U)</text>
              </svg>
            </div>
            <div className="wb-chart-foot"><span>SHOTGUN DAMAGE IS THE ALL-PELLETS-HIT MAXIMUM.</span><span>RANGE CAP IS TAKEN DIRECTLY FROM WEAPON CONFIG.</span></div>
          </div>
        </section>

        <section className="wb-section wb-lab-grid">
          <article className="wb-lab-card">
            <div className="wb-panel-heading"><div><span className="wb-section-index">05 / PELLET LAB</span><h2>SHOTGUN SPREAD</h2></div><span className="wb-source-note">BREACH-12 · {WEAPONS.shotgun.pellets} PELLETS</span></div>
            <div className="wb-pellet-layout">
              <div className="wb-pellet-plot">
                <svg viewBox="0 0 220 220" role="img" aria-label="Deterministic shotgun pellet spread simulation">
                  <circle cx="110" cy="110" r="88" className="wb-pellet-boundary" />
                  <line x1="110" x2="110" y1="12" y2="208" className="wb-pellet-axis" />
                  <line x1="12" x2="208" y1="110" y2="110" className="wb-pellet-axis" />
                  <circle cx="110" cy="110" r={settings.targetRadius * plotScale} className="wb-target-zone" />
                  {shotgunPattern.map((point, index) => (
                    <circle key={index} cx={110 + point.x * plotScale} cy={110 - point.y * plotScale} r="5" className={point.hit ? "wb-pellet-hit" : "wb-pellet-miss"} />
                  ))}
                  <circle cx="110" cy="110" r="2.5" className="wb-pellet-center" />
                </svg>
              </div>
              <div className="wb-pellet-stats">
                <strong>{pelletHits}<small> / {WEAPONS.shotgun.pellets}</small></strong>
                <span>PELLETS INSIDE TARGET</span>
                <div><b>SPREAD</b><span>{WEAPONS.shotgun.spread.toFixed(3)} rad total angular width</span></div>
                <div><b>DISTANCE</b><span>{distance} world units</span></div>
                <div><b>TARGET RADIUS</b><span>{settings.targetRadius.toFixed(2)} units</span></div>
                <label>TARGET RADIUS <b>{settings.targetRadius.toFixed(2)} u</b><input type="range" min="0.35" max="1.4" step="0.05" value={settings.targetRadius} onChange={(event) => updateSettings({ targetRadius: Number(event.target.value) })} /></label>
                <small>Fixed-seed visualization using the server's uniform yaw/pitch spread bounds. One sample pattern, not a guaranteed hit probability.</small>
              </div>
            </div>
          </article>

          <article className="wb-lab-card wb-reload-card">
            <div className="wb-panel-heading"><div><span className="wb-section-index">06 / SUSTAINED FIRE</span><h2>MAGAZINE ECONOMY</h2></div><span className="wb-source-note">SELECTED WEAPON</span></div>
            <div className="wb-economy-select"><select aria-label="Select weapon for magazine economy" value={weaponA} onChange={(event) => setWeaponA(event.target.value as WeaponId)}>{WEAPON_IDS.map((id) => <option key={id} value={id}>{WEAPONS[id].label}</option>)}</select></div>
            <div className="wb-economy-big"><strong>{formatNumber(metricsA.potentialKillsPerMagazine, 2)}×</strong><span>THEORETICAL KILLS / MAGAZINE</span></div>
            <div className="wb-economy-line"><span>MAGAZINE DAMAGE</span><b>{formatNumber(metricsA.magazineDamage, 0)} HP</b></div>
            <div className="wb-economy-line"><span>RELOAD DURATION</span><b>{(metricsA.reloadMs / 1000).toFixed(2)}s</b></div>
            <div className="wb-economy-line"><span>RELOAD DOWNTIME</span><b>{formatNumber(metricsA.reloadDowntimePercent)}%</b></div>
            <div className="wb-economy-line"><span>SUSTAINED BODY DPS</span><b>{formatNumber(metricsA.sustainedBodyDps)}</b></div>
            <p className="wb-table-note">Magazine damage assumes every shot connects and, for the shotgun, every pellet hits the same target. Kills per magazine are damage divided by target health.</p>
          </article>
        </section>

        <section className="wb-export-panel">
          <div><span className="wb-section-index">07 / REPORTING</span><h2>EXPORT BALANCE REPORT</h2><p>Download the current scenario, assumptions and calculated weapon metrics. Production configuration is never modified.</p></div>
          <div className="wb-export-actions"><button onClick={() => downloadReport("json")}>EXPORT JSON <b>↓</b></button><button onClick={() => downloadReport("csv")}>EXPORT CSV <b>↓</b></button></div>
        </section>

        <footer className="wb-footer"><span>SHOTCLASH / WEAPON LAB</span><span>READ-ONLY · SIMULATION ONLY · {WEAPON_IDS.length} WEAPONS</span><a href="/">RETURN TO ARENA ↗</a></footer>
      </div>
    </main>
  );
}

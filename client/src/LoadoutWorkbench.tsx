import { useEffect, useState } from "react";
import {
  ATTACHMENT_SLOTS,
  WEAPON_IDS,
  getCompatibleAttachments,
  getLoadoutAttachmentCount,
  getWeaponStatsForBuild,
  validateLoadout,
  type AttachmentId,
  type AttachmentSlot,
  type PlayerLoadout,
  type WeaponSlot
} from "../../shared/loadouts.js";
import { WEAPONS, type WeaponId } from "../../shared/gameConfig.js";

interface LoadoutWorkbenchProps {
  loadout: PlayerLoadout;
  onChange: (loadout: PlayerLoadout) => void;
}

interface LoadoutPreset {
  id: string;
  name: string;
  loadout: PlayerLoadout;
}

const PRESET_STORAGE_KEY = "shotclash.loadout-presets";
const SLOT_NAMES: Record<WeaponSlot, string> = { primary: "PRIMARY WEAPON", secondary: "SECONDARY WEAPON" };
const ATTACHMENT_NAMES: Record<AttachmentSlot, string> = {
  optic: "OPTIC",
  barrel: "BARREL",
  grip: "GRIP",
  magazine: "MAGAZINE"
};

function readPresets(): LoadoutPreset[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(PRESET_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry): LoadoutPreset[] => {
      if (!entry || typeof entry !== "object") return [];
      const candidate = entry as { id?: unknown; name?: unknown; loadout?: unknown };
      const validation = validateLoadout(candidate.loadout);
      if (!validation.valid || typeof candidate.id !== "string" || typeof candidate.name !== "string") return [];
      return [{ id: candidate.id, name: candidate.name.slice(0, 24), loadout: validation.loadout }];
    }).slice(0, 6);
  } catch {
    return [];
  }
}

function cloneLoadout(loadout: PlayerLoadout): PlayerLoadout {
  return {
    primary: { weaponId: loadout.primary.weaponId, attachments: { ...loadout.primary.attachments } },
    secondary: { weaponId: loadout.secondary.weaponId, attachments: { ...loadout.secondary.attachments } }
  };
}

function deltaLabel(base: number, current: number, decimals = 0): string {
  const delta = current - base;
  if (Math.abs(delta) < 0.00001) return "—";
  const value = delta.toFixed(decimals);
  return (delta > 0 ? "+" : "") + value;
}

function WeaponPreview({ build }: { build: PlayerLoadout["primary"] }) {
  const barrelLength = build.weaponId === "sniper" ? 155
    : build.weaponId === "shotgun" ? 94
      : build.weaponId === "smg" ? 68
        : build.weaponId === "pistol" ? 42 : 112;
  const hasOptic = Boolean(build.attachments.optic);
  const hasBarrel = Boolean(build.attachments.barrel);
  const barrelExtension = build.attachments.barrel === "barrel_long" ? 34 : build.attachments.barrel === "barrel_suppressor" ? 14 : 0;
  const effectiveBarrelLength = barrelLength + barrelExtension;
  const hasGrip = Boolean(build.attachments.grip);
  const hasMagazine = Boolean(build.attachments.magazine);

  return (
    <svg className="loadout-weapon-preview" viewBox="0 0 460 190" role="img" aria-label={WEAPONS[build.weaponId].label + " attachment preview"}>
      <defs>
        <linearGradient id="weaponSteel" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor="#71838b" />
          <stop offset=".48" stopColor="#293943" />
          <stop offset="1" stopColor="#111a20" />
        </linearGradient>
        <linearGradient id="weaponAccent" x1="0" x2="1">
          <stop offset="0" stopColor="#f7a06a" />
          <stop offset="1" stopColor="#d65c28" />
        </linearGradient>
      </defs>
      <g stroke="#0a1015" strokeWidth="3" strokeLinejoin="round">
        <path d="M48 78 L142 78 L157 94 L142 111 L48 105 Z" fill="#26343b" />
        <rect x="137" y="69" width="126" height="47" rx="7" fill="url(#weaponSteel)" />
        <rect x="151" y="78" width="86" height="9" rx="2" fill="#91a2a8" opacity=".42" />
        <rect x="159" y="99" width="43" height="5" rx="2" fill="#f07835" opacity=".8" />
        <path d={`M255 82 L${255 + effectiveBarrelLength} 86 L${255 + effectiveBarrelLength} 99 L255 103 Z`} fill="#34454e" />
        <rect x={255 + effectiveBarrelLength - (hasBarrel ? 13 : 4)} y="79" width={hasBarrel ? 24 : 9} height="23" rx="3" fill={hasBarrel ? "url(#weaponAccent)" : "#1b282f"} />
        <path d="M176 113 L218 113 L207 160 L188 160 Z" fill="#1a252b" />
        <path d="M226 113 L252 113 L247 142 L229 142 Z" fill="#273740" />
        <rect x="121" y="91" width="19" height="15" rx="3" fill="#151f25" />
        <path d="M145 116 L163 116 L159 128 L143 128 Z" fill="#0c1419" />
        <path d="M181 116 L195 116 L195 127 L181 127 Z" fill="#d4a15e" />
        {hasOptic && <g fill="none" stroke="#dce8eb" strokeWidth="5"><path d="M184 68 L184 57 L239 57 L239 68" /><rect x="194" y="39" width={build.attachments.optic === "optic_3x" ? 43 : 30} height="19" rx="5" fill="#1c2b33" stroke="#8db2c0" /></g>}
        {hasGrip && <path d="M263 108 L280 108 L275 148 L260 148 Z" fill="#1b252b" stroke="#82959d" />}
        {hasMagazine && <path d={build.attachments.magazine === "mag_extended" ? "M211 113 L233 113 L239 170 L217 170 Z" : "M211 113 L233 113 L232 151 L216 151 Z"} fill="#394a52" stroke="#a1b1b7" />}
        <path d="M88 78 L112 78 L112 67 L126 67 L126 78" fill="none" stroke="#9eabb0" strokeWidth="4" />
      </g>
      <path d="M40 174 H420" stroke="#42545e" strokeDasharray="4 7" />
      <text x="42" y="185" fill="#71858f" fontSize="8" letterSpacing="2">FIELD MODIFICATION PREVIEW</text>
    </svg>
  );
}

export function WeaponLoadoutWorkbench({ loadout, onChange }: LoadoutWorkbenchProps) {
  const [activeSlot, setActiveSlot] = useState<WeaponSlot>("primary");
  const [presetName, setPresetName] = useState("");
  const [presets, setPresets] = useState<LoadoutPreset[]>(readPresets);
  const currentBuild = loadout[activeSlot];
  const otherBuild = loadout[activeSlot === "primary" ? "secondary" : "primary"];
  const baseStats = WEAPONS[currentBuild.weaponId];
  const buildStats = getWeaponStatsForBuild(currentBuild);

  useEffect(() => {
    try {
      window.localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
    } catch {
      // Presets remain usable in memory if browser storage is unavailable.
    }
  }, [presets]);

  const updateBuild = (nextBuild: PlayerLoadout["primary"]): void => {
    onChange({ ...loadout, [activeSlot]: nextBuild });
  };

  const chooseWeapon = (weaponId: WeaponId): void => {
    if (weaponId === otherBuild.weaponId) return;
    updateBuild({ weaponId, attachments: {} });
  };

  const chooseAttachment = (slot: AttachmentSlot, value: string): void => {
    const attachments = { ...currentBuild.attachments };
    if (value) attachments[slot] = value as AttachmentId;
    else delete attachments[slot];
    updateBuild({ ...currentBuild, attachments });
  };

  const savePreset = (): void => {
    const cleanName = presetName.trim().replace(/\s+/g, " ").slice(0, 24)
      || "LOADOUT " + String(presets.length + 1).padStart(2, "0");
    const existing = presets.find((preset) => preset.name.toLowerCase() === cleanName.toLowerCase());
    const next: LoadoutPreset = {
      id: existing?.id ?? String(Date.now()),
      name: cleanName,
      loadout: cloneLoadout(loadout)
    };
    setPresets((current) => [next, ...current.filter((preset) => preset.id !== next.id)].slice(0, 6));
    setPresetName("");
  };

  const applyPreset = (preset: LoadoutPreset): void => onChange(cloneLoadout(preset.loadout));

  const statRows = [
    { label: "DAMAGE", base: baseStats.damage, current: buildStats.damage, baseText: String(baseStats.damage), currentText: String(buildStats.damage), delta: deltaLabel(baseStats.damage, buildStats.damage), better: "higher" },
    { label: "FIRE RATE", base: 60000 / baseStats.fireIntervalMs, current: 60000 / buildStats.fireIntervalMs, baseText: String(Math.round(60000 / baseStats.fireIntervalMs)), currentText: String(Math.round(60000 / buildStats.fireIntervalMs)), delta: deltaLabel(60000 / baseStats.fireIntervalMs, 60000 / buildStats.fireIntervalMs), better: "higher" },
    { label: "MAGAZINE", base: baseStats.magazine, current: buildStats.magazine, baseText: String(baseStats.magazine), currentText: String(buildStats.magazine), delta: deltaLabel(baseStats.magazine, buildStats.magazine), better: "higher" },
    { label: "RELOAD", base: baseStats.reloadMs, current: buildStats.reloadMs, baseText: (baseStats.reloadMs / 1000).toFixed(2) + "s", currentText: (buildStats.reloadMs / 1000).toFixed(2) + "s", delta: deltaLabel(baseStats.reloadMs / 1000, buildStats.reloadMs / 1000, 2) + "s", better: "lower" },
    { label: "RANGE", base: baseStats.range, current: buildStats.range, baseText: baseStats.range + "m", currentText: buildStats.range + "m", delta: deltaLabel(baseStats.range, buildStats.range) + "m", better: "higher" },
    { label: "SPREAD", base: baseStats.spread, current: buildStats.spread, baseText: (baseStats.spread * 1000).toFixed(1), currentText: (buildStats.spread * 1000).toFixed(1), delta: deltaLabel(baseStats.spread * 1000, buildStats.spread * 1000, 1), better: "lower" }
  ];

  return (
    <section className="loadout-workbench" aria-label="Weapon loadout customization">
      <header className="loadout-workbench-heading">
        <div><span className="loadout-eyebrow">SHOTCLASH ARMORY / FIELD CONFIGURATION</span><h2>BUILD YOUR LOADOUT</h2></div>
        <span className="loadout-capacity">2 WEAPONS · 4 ATTACHMENT RAILS</span>
      </header>

      <div className="loadout-slot-tabs" role="tablist" aria-label="Weapon slot">
        {(["primary", "secondary"] as const).map((slot, index) => (
          <button key={slot} type="button" role="tab" aria-selected={activeSlot === slot}
            className={activeSlot === slot ? "active" : ""}
            onClick={() => setActiveSlot(slot)}>
            <span>0{index + 1}</span><b>{SLOT_NAMES[slot]}</b><small>{WEAPONS[loadout[slot].weaponId].label}</small>
          </button>
        ))}
      </div>

      <div className="loadout-editor-grid">
        <section className="loadout-preview-panel">
          <div className="loadout-panel-kicker"><span>LIVE BUILD PREVIEW</span><b>01 / 02</b></div>
          <WeaponPreview build={currentBuild} />
          <div className="loadout-preview-caption">
            <div><span>{activeSlot === "primary" ? "PRIMARY PLATFORM" : "SECONDARY PLATFORM"}</span><b>{WEAPONS[currentBuild.weaponId].label}</b></div>
            <small>{Object.values(currentBuild.attachments).filter(Boolean).length} / 4 MODS INSTALLED</small>
          </div>
          <div className="loadout-preview-tags">
            {ATTACHMENT_SLOTS.map((slot) => (
              <span key={slot} className={currentBuild.attachments[slot] ? "installed" : ""}>{ATTACHMENT_NAMES[slot]} {currentBuild.attachments[slot] ? "· FITTED" : "· STOCK"}</span>
            ))}
          </div>
        </section>

        <section className="loadout-config-panel">
          <label className="loadout-field">
            <span>WEAPON PLATFORM</span>
            <select value={currentBuild.weaponId} onChange={(event) => chooseWeapon(event.target.value as WeaponId)}>
              {WEAPON_IDS.map((weaponId) => (
                <option key={weaponId} value={weaponId} disabled={weaponId === otherBuild.weaponId}>{WEAPONS[weaponId].label}</option>
              ))}
            </select>
          </label>
          <div className="loadout-attachment-list">
            {ATTACHMENT_SLOTS.map((slot) => {
              const options = getCompatibleAttachments(slot, currentBuild.weaponId);
              const selectedId = currentBuild.attachments[slot] ?? "";
              const selected = options.find((attachment) => attachment.id === selectedId);
              return (
                <label className="loadout-attachment-field" key={slot}>
                  <span>{ATTACHMENT_NAMES[slot]} <small>{options.length} AVAILABLE</small></span>
                  <select value={selectedId} onChange={(event) => chooseAttachment(slot, event.target.value)}>
                    <option value="">STANDARD / NONE</option>
                    {options.map((attachment) => <option key={attachment.id} value={attachment.id}>{attachment.name}</option>)}
                  </select>
                  <small>{selected?.description ?? "Keep the factory configuration in this slot."}</small>
                </label>
              );
            })}
          </div>
          <div className="loadout-balance-note"><b>FIELD NOTE</b> Attachments are sidegrades. Every benefit carries a measurable trade-off.</div>
        </section>
      </div>

      <section className="loadout-stat-panel" aria-label="Base and modified weapon statistics">
        <div className="loadout-section-heading"><div><span>PERFORMANCE ANALYSIS</span><b>BASELINE VS CURRENT BUILD</b></div><small>Changes are applied in the match</small></div>
        <div className="loadout-stat-header"><span>ATTRIBUTE</span><span>STOCK</span><span>BUILD</span><span>DELTA</span></div>
        {statRows.map((row) => {
          const improved = row.current === row.base ? false : row.better === "higher" ? row.current > row.base : row.current < row.base;
          return (
            <div className="loadout-stat-row" key={row.label}>
              <span>{row.label}</span><b>{row.baseText}</b><b>{row.currentText}</b><span className={row.current === row.base ? "" : improved ? "positive" : "tradeoff"}>{row.delta}</span>
            </div>
          );
        })}
        <p className="loadout-stat-footnote">Fire rate is shown in rounds per minute. Spread is shown in milliradians. Lower spread and reload time are better.</p>
      </section>

      <section className="loadout-preset-panel">
        <div className="loadout-section-heading"><div><span>PERSONAL ARMORY</span><b>SAVED LOADOUT PRESETS</b></div><small>{presets.length} / 6 STORED LOCALLY</small></div>
        <div className="loadout-preset-actions">
          <input aria-label="Preset name" maxLength={24} value={presetName} onChange={(event) => setPresetName(event.target.value)} placeholder="NAME THIS LOADOUT" />
          <button type="button" onClick={savePreset}>SAVE PRESET +</button>
        </div>
        <div className="loadout-preset-list">
          {presets.length === 0 && <span className="loadout-empty-presets">No saved presets yet. Save this build to keep it.</span>}
          {presets.map((preset) => (
            <div className="loadout-preset-item" key={preset.id}>
              <button type="button" className="loadout-preset-apply" onClick={() => applyPreset(preset)}>
                <b>{preset.name}</b><small>{WEAPONS[preset.loadout.primary.weaponId].label} / {WEAPONS[preset.loadout.secondary.weaponId].label}</small>
              </button>
              <button type="button" className="loadout-preset-delete" aria-label={"Delete " + preset.name} onClick={() => setPresets((current) => current.filter((item) => item.id !== preset.id))}>×</button>
            </div>
          ))}
        </div>
        <div className="loadout-footer-line"><span>{getLoadoutAttachmentCount(loadout)} ATTACHMENTS FITTED</span><span>LOCAL PRESETS · SERVER-VALIDATED BEFORE JOIN</span></div>
      </section>
    </section>
  );
}

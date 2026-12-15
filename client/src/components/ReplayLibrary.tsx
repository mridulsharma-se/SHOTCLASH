import {useEffect,useRef,useState} from "react";
import {deleteReplay,exportReplayFile,importReplayFile,listReplays,loadReplay} from "../game/ReplayStorage.js";
import type {ReplayFile,ReplaySummary} from "../../../shared/replay.js";
interface Props{onClose:()=>void;onOpen:(file:ReplayFile)=>void;}
const duration=(ticks:number)=>{const sec=Math.floor(ticks/60);return Math.floor(sec/60).toString().padStart(2,"0")+":"+String(sec%60).padStart(2,"0");};
export function ReplayLibrary({onClose,onOpen}:Props){
 const [items,setItems]=useState<ReplaySummary[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const input=useRef<HTMLInputElement|null>(null);
 const refresh=async()=>{try{setItems(await listReplays());setError("");}catch(e){setError(e instanceof Error?e.message:"Could not read local replays.");}};
 useEffect(()=>{void refresh();},[]);
 const open=async(id:string)=>{setBusy(true);try{const file=await loadReplay(id);if(!file)throw new Error("Replay not found.");onOpen(file);}catch(e){setError(e instanceof Error?e.message:"Could not open replay.");}finally{setBusy(false);}};
 const exportFile=async(id:string)=>{setBusy(true);try{const blob=await exportReplayFile(id),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="shotclash-replay-"+id.slice(0,8)+".json";a.click();URL.revokeObjectURL(url);}catch(e){setError(e instanceof Error?e.message:"Could not export replay.");}finally{setBusy(false);}};
 const importFile=async(file:File|undefined)=>{if(!file)return;setBusy(true);try{await importReplayFile(file);await refresh();}catch(e){setError(e instanceof Error?e.message:"Could not import replay.");}finally{setBusy(false);if(input.current)input.current.value="";}};
 const remove=async(id:string)=>{setBusy(true);try{await deleteReplay(id);await refresh();}catch(e){setError(e instanceof Error?e.message:"Could not delete replay.");}finally{setBusy(false);}};
 return <div className="replay-library-overlay" role="presentation" onClick={onClose}><section className="replay-library-panel" role="dialog" aria-modal="true" aria-labelledby="replay-library-title" onClick={e=>e.stopPropagation()}>
  <header className="replay-library-header"><div><span className="eyebrow">SHOTCLASH · LOCAL ARCHIVE</span><h2 id="replay-library-title">MATCH REPLAYS</h2><p>Recorded simulation data stays in this browser until you export or delete it.</p></div><button className="replay-close" onClick={onClose} aria-label="Close replay library">×</button></header>
  <div className="replay-library-actions"><input ref={input} type="file" accept=".json,application/json" hidden onChange={e=>void importFile(e.target.files?.[0])}/><button className="overlay-primary" onClick={()=>input.current?.click()} disabled={busy}>IMPORT REPLAY</button><span>{items.length} SAVED FILE{items.length===1?"":"S"}</span></div>
  {error&&<p className="replay-error" role="alert">{error}</p>}
  <div className="replay-list">{!items.length&&!error&&<div className="replay-empty"><b>NO REPLAYS SAVED</b><span>Complete a multiplayer match or import a replay file.</span></div>}
   {items.map(r=><article className="replay-list-row" key={r.id}><div className="replay-list-main"><b>{r.mapId==="cargo"?"CARGO-02":"INDUSTRIAL-01"} <i>{r.mode.toUpperCase()}</i></b><span>{new Date(r.startedAt).toLocaleString()} · {duration(r.durationTicks)} · {r.playerCount} PLAYERS</span><small>{r.complete?(r.winner?r.winner+" · COMPLETE":"COMPLETE"):"PARTIAL RECORDING"}</small></div><div className="replay-list-actions"><button onClick={()=>void open(r.id)} disabled={busy}>WATCH</button><button onClick={()=>void exportFile(r.id)} disabled={busy}>EXPORT</button><button className="danger" onClick={()=>void remove(r.id)} disabled={busy}>DELETE</button></div></article>)}
  </div><footer className="replay-library-footer"><span>JSON REPLAY FORMAT · VERSION 1</span><button className="overlay-secondary" onClick={onClose}>CLOSE ARCHIVE</button></footer>
 </section></div>;
}
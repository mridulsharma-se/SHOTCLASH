import { validateReplayFile,type ReplayChunk,type ReplayEvent,type ReplayFile,type ReplayFrame,type ReplayHeader,type ReplayPlayerInfo,type ReplaySummary } from "../../../shared/replay.js";
interface Meta extends ReplaySummary{header:ReplayHeader;players:ReplayPlayerInfo[];winner?:string;chunkCount:number;updatedAt:number;}
interface ChunkRecord{key:string;replayId:string;index:number;frames:ReplayFrame[];events:ReplayEvent[];}
const DB="shotclash-replay-library";let dbPromise:Promise<IDBDatabase>|null=null;
const req=<T,>(r:IDBRequest<T>)=>new Promise<T>((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error??new Error("Replay storage request failed."));});
const done=(tx:IDBTransaction)=>new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error??new Error("Replay transaction failed."));tx.onabort=()=>reject(tx.error??new Error("Replay transaction aborted."));});
function openDb():Promise<IDBDatabase>{
 if(typeof indexedDB==="undefined")return Promise.reject(new Error("This browser does not support local replay storage."));
 if(dbPromise)return dbPromise;
 const pending=new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open(DB,1);r.onupgradeneeded=()=>{const d=r.result;if(!d.objectStoreNames.contains("replays"))d.createObjectStore("replays",{keyPath:"id"});if(!d.objectStoreNames.contains("chunks")){const s=d.createObjectStore("chunks",{keyPath:"key"});s.createIndex("byReplayId","replayId",{unique:false});}};r.onsuccess=()=>{r.result.onversionchange=()=>r.result.close();resolve(r.result);};r.onerror=()=>reject(r.error??new Error("Could not open replay storage."));r.onblocked=()=>reject(new Error("Replay storage is busy in another tab."));});
 const wrapped=pending.catch((error:unknown)=>{dbPromise=null;throw error;});
 dbPromise=wrapped;
 return wrapped;
}
export async function persistReplayChunk(c:ReplayChunk,index:number):Promise<void>{
 const d=await openDb(),tx=d.transaction(["replays","chunks"],"readwrite");
 const meta:Meta={id:c.replayId,header:c.header,mapId:c.header.mapId,mode:c.header.mode,startedAt:c.header.startedAt,durationTicks:c.durationTicks,playerCount:c.players.length,players:c.players,complete:c.complete,...(c.winner?{winner:c.winner}:{}),chunkCount:index+1,updatedAt:Date.now()};
 tx.objectStore("replays").put(meta);const key=c.replayId+":"+String(index).padStart(6,"0");
 tx.objectStore("chunks").put({key,replayId:c.replayId,index,frames:c.frames,events:c.events} satisfies ChunkRecord);await done(tx);
}
export async function listReplays():Promise<ReplaySummary[]>{
 const d=await openDb(),tx=d.transaction("replays","readonly"),records=await req(tx.objectStore("replays").getAll()) as Meta[];await done(tx);
 return records.map(({id,mapId,mode,startedAt,durationTicks,playerCount,complete,winner})=>({id,mapId,mode,startedAt,durationTicks,playerCount,complete,...(winner?{winner}:{})})).sort((a,b)=>b.startedAt-a.startedAt);
}
export async function loadReplay(id:string):Promise<ReplayFile|null>{
 const d=await openDb(),tx=d.transaction(["replays","chunks"],"readonly");
 const [meta,records]=await Promise.all([req(tx.objectStore("replays").get(id)) as Promise<Meta|undefined>,req(tx.objectStore("chunks").index("byReplayId").getAll(id)) as Promise<ChunkRecord[]>]);
 await done(tx);if(!meta)return null;records.sort((a,b)=>a.index-b.index);
 const frames=records.flatMap(c=>c.frames),events=records.flatMap(c=>c.events);frames.sort((a,b)=>a.tick-b.tick);events.sort((a,b)=>a.tick-b.tick);
 return {header:meta.header,players:meta.players,frames,events,durationTicks:meta.durationTicks,complete:meta.complete,...(meta.winner?{winner:meta.winner}:{})};
}
export async function deleteReplay(id:string):Promise<void>{
 const d=await openDb(),read=d.transaction("chunks","readonly");
 const rows=await req(read.objectStore("chunks").index("byReplayId").getAll(id)) as ChunkRecord[];
 await done(read);
 const tx=d.transaction(["replays","chunks"],"readwrite"),store=tx.objectStore("chunks");
 for(const row of rows)store.delete(row.key);
 tx.objectStore("replays").delete(id);await done(tx);
}
export async function importReplayFile(file:File):Promise<ReplaySummary>{
 if(file.size>20*1024*1024)throw new Error("Replay files must be 20 MB or smaller.");
 let parsed:unknown;try{parsed=JSON.parse(await file.text());}catch{throw new Error("This file is not valid replay JSON.");}
 const replay=validateReplayFile(parsed);if(!replay)throw new Error("This replay is invalid, unsupported, or exceeds the storage limits.");
 const chunk:ReplayChunk={replayId:replay.header.id,header:replay.header,players:replay.players,frames:replay.frames,events:replay.events,durationTicks:replay.durationTicks,complete:replay.complete,...(replay.winner?{winner:replay.winner}:{})};
 await deleteReplay(replay.header.id).catch(()=>undefined);await persistReplayChunk(chunk,0);
 return {id:replay.header.id,mapId:replay.header.mapId,mode:replay.header.mode,startedAt:replay.header.startedAt,durationTicks:replay.durationTicks,playerCount:replay.players.length,complete:replay.complete,...(replay.winner?{winner:replay.winner}:{})};
}
export async function exportReplayFile(id:string):Promise<Blob>{const replay=await loadReplay(id);if(!replay)throw new Error("Replay not found in local storage.");return new Blob([JSON.stringify(replay)],{type:"application/json"});}
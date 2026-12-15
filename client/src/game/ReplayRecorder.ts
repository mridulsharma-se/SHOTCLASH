import {isReplayChunk,REPLAY_TICK_RATE,type ReplayChunk} from "../../../shared/replay.js";
import {persistReplayChunk} from "./ReplayStorage.js";
/** Receives authoritative server chunks and writes them incrementally to IndexedDB. */
export class ReplayRecorder{
 private replayIdValue:string|null=null;private nextIndex=0;private startTick:number|null=null;private complete=false;
 get replayId():string|null{return this.replayIdValue;}
 get isComplete():boolean{return this.complete;}
 async receiveChunk(value:unknown):Promise<boolean>{
  if(!isReplayChunk(value))throw new Error("The game server sent an invalid replay chunk.");
  if(this.replayIdValue&&this.replayIdValue!==value.replayId)return false;if(this.complete)return true;
  if(this.startTick===null){
   const firstFrame=value.frames[0]?.tick??Number.POSITIVE_INFINITY;
   const firstEvent=value.events[0]?.tick??Number.POSITIVE_INFINITY;
   const first=Math.min(firstFrame,firstEvent);this.startTick=Number.isFinite(first)?first:value.durationTicks;
  }
  this.replayIdValue=value.replayId;
  const start=this.startTick??value.durationTicks;this.startTick=start;
  const normalized:ReplayChunk={
   ...value,
   header:{...value.header,startedAt:value.header.startedAt+(start/REPLAY_TICK_RATE)*1000},
   durationTicks:Math.max(0,value.durationTicks-start),
   players:value.players.map(p=>({...p,joinedAtTick:Math.max(0,(p.joinedAtTick??start)-start)})),
   frames:value.frames.map(f=>({...f,tick:Math.max(0,f.tick-start)})),
   events:value.events.map(e=>({...e,tick:Math.max(0,e.tick-start)}))
  };
  await persistReplayChunk(normalized,this.nextIndex++);this.complete=value.complete;return this.complete;
 }
}
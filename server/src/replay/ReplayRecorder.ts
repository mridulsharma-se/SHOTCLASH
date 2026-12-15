import { randomUUID } from "node:crypto";
import { MAX_REPLAY_DURATION_TICKS,REPLAY_TICK_RATE,type ReplayChunk,type ReplayEvent,type ReplayFrame,type ReplayHeader,type ReplayPlayerInfo,type ReplayPlayerSample } from "../../../shared/replay.js";
import type { ArenaMapId,WeaponId } from "../../../shared/gameConfig.js";
export interface ReplaySourcePlayer{id:string;name:string;team:number;x:number;y:number;z:number;yaw:number;pitch:number;vx:number;vz:number;health:number;ammo:number;weaponId:WeaponId;kills:number;deaths:number;connected:boolean;}
export interface ReplayMatchState{redScore:number;blueScore:number;remainingSeconds:number;}
const q=(v:number,s:number)=>Math.round(v*s);
/** Stores authoritative simulation samples and combat events only; no render or asset data. */
export class ReplayRecorder{
 readonly replayId:string;readonly header:ReplayHeader;
 private readonly players=new Map<string,ReplayPlayerInfo>();private readonly lastSamples=new Map<string,ReplayPlayerSample>();
 private readonly pendingFrames:ReplayFrame[]=[];private readonly pendingEvents:ReplayEvent[]=[];private completed=false;
 constructor(mapId:ArenaMapId,mode:"ffa"|"tdm",startedAt=Date.now()){this.replayId=randomUUID();this.header={id:this.replayId,version:1,mapId,mode,startedAt,tickRate:REPLAY_TICK_RATE};}
 registerPlayer(p:Pick<ReplaySourcePlayer,"id"|"name"|"team">,tick:number):void{if(this.completed)return;this.players.set(p.id,{id:p.id,name:p.name,team:p.team,joinedAtTick:tick});this.recordEvent({tick,type:"join",playerId:p.id});}
 recordEvent(e:ReplayEvent):void{if(this.completed||e.tick>MAX_REPLAY_DURATION_TICKS)return;this.pendingEvents.push(e);if(this.pendingEvents.length>100000)this.pendingEvents.shift();}
 recordFrame(tick:number,source:readonly ReplaySourcePlayer[],state:ReplayMatchState={redScore:0,blueScore:0,remainingSeconds:0}):void{
  if(this.completed||tick>MAX_REPLAY_DURATION_TICKS)return;const active=new Set<string>();
  for(const p of source){active.add(p.id);const prior=this.players.get(p.id);this.players.set(p.id,{id:p.id,name:p.name,team:p.team,joinedAtTick:prior?.joinedAtTick??tick});
   const flags=(p.health>0?1:0)|(p.connected?2:0);
   const sample:ReplayPlayerSample=[p.id,q(p.x,100),q(p.y,100),q(p.z,100),q(p.yaw,1000),q(p.pitch,1000),q(p.vx,100),q(p.vz,100),Math.max(0,Math.round(p.health)),Math.max(0,Math.round(p.ammo)),p.weaponId,Math.max(0,Math.round(p.kills)),Math.max(0,Math.round(p.deaths)),flags];
   this.lastSamples.set(p.id,sample);
  }
  for(const [id,sample] of this.lastSamples)if(!active.has(id))sample[13]&=~2;
  const players=Array.from(this.lastSamples.values(),sample=>[...sample] as ReplayPlayerSample);
  this.pendingFrames.push({tick,players,redScore:Math.max(0,Math.round(state.redScore)),blueScore:Math.max(0,Math.round(state.blueScore)),remainingSeconds:Math.max(0,Math.round(state.remainingSeconds))});
  if(this.pendingFrames.length>9001)this.pendingFrames.shift();
 }
 createChunk(durationTicks:number,complete=false,winner?:string):ReplayChunk|null{
  if(this.completed)return null;const frames=this.pendingFrames.splice(0),events=this.pendingEvents.splice(0);
  if(!frames.length&&!events.length&&!complete&&!this.players.size)return null;
  const chunk:ReplayChunk={replayId:this.replayId,header:this.header,players:Array.from(this.players.values()),frames,events,durationTicks:Math.min(MAX_REPLAY_DURATION_TICKS,Math.max(0,Math.floor(durationTicks))),complete,...(winner?{winner}:{})};
  if(complete)this.completed=true;return chunk;
 }
}
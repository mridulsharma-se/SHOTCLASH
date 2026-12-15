import type { ArenaMapId, WeaponId } from "./gameConfig.js";
export const REPLAY_VERSION=1 as const;
export const REPLAY_TICK_RATE=60;
export const REPLAY_SAMPLE_INTERVAL_TICKS=6;
export const MAX_REPLAY_DURATION_TICKS=REPLAY_TICK_RATE*60*15;
export interface ReplayHeader{id:string;version:typeof REPLAY_VERSION;mapId:ArenaMapId;mode:"ffa"|"tdm";startedAt:number;tickRate:typeof REPLAY_TICK_RATE;}
export interface ReplayPlayerInfo{id:string;name:string;team:number;joinedAtTick?:number;}
/** [id,xCm,yCm,zCm,yawMilliRad,pitchMilliRad,vxCmPerSec,vzCmPerSec,health,ammo,weapon,kills,deaths,flags]; flags: alive=1, connected=2. */
export type ReplayPlayerSample=[string,number,number,number,number,number,number,number,number,number,WeaponId,number,number,number];
export interface ReplayFrame{tick:number;players:ReplayPlayerSample[];redScore?:number;blueScore?:number;remainingSeconds?:number;}
export type ReplayEvent=
 |{tick:number;type:"join"|"leave"|"disconnect"|"reconnect";playerId:string}
 |{tick:number;type:"shot";playerId:string;weaponId:WeaponId;x:number;y:number;z:number;yaw:number;pitch:number;hit:boolean}
 |{tick:number;type:"reload"|"equip";playerId:string;weaponId:WeaponId}
 |{tick:number;type:"damage";attackerId:string;targetId:string;amount:number;remainingHealth:number}
 |{tick:number;type:"kill";attackerId:string;victimId:string;weaponId:WeaponId;damage:number}
 |{tick:number;type:"death";playerId:string;attackerId:string;weaponId:WeaponId}
 |{tick:number;type:"respawn";playerId:string;x:number;y:number;z:number;yaw:number}
 |{tick:number;type:"matchEnd";winner:string};
export interface ReplayChunk{replayId:string;header:ReplayHeader;players:ReplayPlayerInfo[];frames:ReplayFrame[];events:ReplayEvent[];durationTicks:number;complete:boolean;winner?:string;}
export interface ReplayFile{header:ReplayHeader;players:ReplayPlayerInfo[];frames:ReplayFrame[];events:ReplayEvent[];durationTicks:number;complete:boolean;winner?:string;}
export interface ReplaySummary{id:string;mapId:ArenaMapId;mode:"ffa"|"tdm";startedAt:number;durationTicks:number;playerCount:number;complete:boolean;winner?:string;}
const WEAPONS=new Set<string>(["assaultRifle","sniper","shotgun","smg","pistol"]);
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
export function isReplayHeader(v:unknown):v is ReplayHeader{return record(v)&&typeof v.id==="string"&&v.id.length>0&&v.id.length<=128&&v.version===REPLAY_VERSION&&(v.mapId==="industrial"||v.mapId==="cargo")&&(v.mode==="ffa"||v.mode==="tdm")&&Number.isFinite(v.startedAt)&&v.tickRate===REPLAY_TICK_RATE;}
function playerInfo(v:unknown):v is ReplayPlayerInfo{return record(v)&&typeof v.id==="string"&&v.id.length>0&&v.id.length<=128&&typeof v.name==="string"&&v.name.length<=32&&Number.isInteger(v.team)&&(v.team as number)>=0&&(v.team as number)<=1&&(v.joinedAtTick===undefined||(Number.isSafeInteger(v.joinedAtTick)&&(v.joinedAtTick as number)>=0));}
function frame(v:unknown):v is ReplayFrame{
 if(!record(v)||!Number.isSafeInteger(v.tick)||(v.tick as number)<0||!Array.isArray(v.players)||v.players.length>32)return false;
 if(v.redScore!==undefined&&!Number.isFinite(v.redScore))return false;if(v.blueScore!==undefined&&!Number.isFinite(v.blueScore))return false;if(v.remainingSeconds!==undefined&&!Number.isFinite(v.remainingSeconds))return false;
 return v.players.every((p:unknown)=>{if(!Array.isArray(p)||p.length!==14||typeof p[0]!=="string"||typeof p[10]!=="string"||!WEAPONS.has(p[10]))return false;for(let i=1;i<p.length;i++){if(i!==10&&(typeof p[i]!=="number"||!Number.isFinite(p[i])))return false;}return true;});
}
function event(v:unknown):v is ReplayEvent{
 if(!record(v)||!Number.isSafeInteger(v.tick)||(v.tick as number)<0)return false;const t=v.type;
 if(t==="join"||t==="leave"||t==="disconnect"||t==="reconnect")return typeof v.playerId==="string";
 if(t==="shot")return typeof v.playerId==="string"&&typeof v.weaponId==="string"&&WEAPONS.has(v.weaponId)&&Number.isFinite(v.x)&&Number.isFinite(v.y)&&Number.isFinite(v.z)&&Number.isFinite(v.yaw)&&Number.isFinite(v.pitch)&&typeof v.hit==="boolean";
 if(t==="reload"||t==="equip")return typeof v.playerId==="string"&&typeof v.weaponId==="string"&&WEAPONS.has(v.weaponId);
 if(t==="damage")return typeof v.attackerId==="string"&&typeof v.targetId==="string"&&Number.isFinite(v.amount)&&Number.isFinite(v.remainingHealth);
 if(t==="kill")return typeof v.attackerId==="string"&&typeof v.victimId==="string"&&typeof v.weaponId==="string"&&WEAPONS.has(v.weaponId)&&Number.isFinite(v.damage);
 if(t==="death")return typeof v.playerId==="string"&&typeof v.attackerId==="string"&&typeof v.weaponId==="string"&&WEAPONS.has(v.weaponId);
 if(t==="respawn")return typeof v.playerId==="string"&&Number.isFinite(v.x)&&Number.isFinite(v.y)&&Number.isFinite(v.z)&&Number.isFinite(v.yaw);
 return t==="matchEnd"&&typeof v.winner==="string";
}
export function isReplayChunk(v:unknown):v is ReplayChunk{return record(v)&&typeof v.replayId==="string"&&v.replayId.length<=128&&isReplayHeader(v.header)&&v.header.id===v.replayId&&Array.isArray(v.players)&&v.players.length<=32&&Array.isArray(v.frames)&&v.frames.length<=600&&Array.isArray(v.events)&&v.events.length<=5000&&Number.isSafeInteger(v.durationTicks)&&(v.durationTicks as number)>=0&&(v.durationTicks as number)<=MAX_REPLAY_DURATION_TICKS&&typeof v.complete==="boolean"&&v.players.every(playerInfo)&&v.frames.every(frame)&&v.events.every(event);}
export function validateReplayFile(v:unknown):ReplayFile|null{
 if(!record(v)||!isReplayHeader(v.header)||!Array.isArray(v.players)||v.players.length>32||!Array.isArray(v.frames)||v.frames.length>9001||!Array.isArray(v.events)||v.events.length>100000||!Number.isSafeInteger(v.durationTicks)||(v.durationTicks as number)<0||(v.durationTicks as number)>MAX_REPLAY_DURATION_TICKS||typeof v.complete!=="boolean")return null;
 if(!v.players.every(playerInfo)||!v.frames.every(frame)||!v.events.every(event))return null;
 let last=-1;for(const f of v.frames as ReplayFrame[]){if(f.tick<last||f.tick>(v.durationTicks as number)+REPLAY_TICK_RATE)return null;last=f.tick;}
 for(const e of v.events as ReplayEvent[])if(e.tick>(v.durationTicks as number)+REPLAY_TICK_RATE)return null;
 return v as unknown as ReplayFile;
}
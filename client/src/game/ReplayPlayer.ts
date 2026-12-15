import type {ReplayEvent,ReplayFile,ReplayPlayerSample} from "../../../shared/replay.js";
export interface ReplayPlaybackPlayer{id:string;name:string;team:number;x:number;y:number;z:number;yaw:number;pitch:number;vx:number;vz:number;health:number;ammo:number;weaponId:ReplayPlayerSample[10];kills:number;deaths:number;alive:boolean;connected:boolean;}
export interface ReplayPlaybackFrame{tick:number;players:ReplayPlaybackPlayer[];redScore:number;blueScore:number;remainingSeconds:number;}
export interface ReplayTimelineMarker{tick:number;type:"kill"|"death";playerId:string;otherPlayerId?:string;}
function decode(s:ReplayPlayerSample,p:{id:string;name:string;team:number}):ReplayPlaybackPlayer{return{id:s[0],name:p.name,team:p.team,x:s[1]/100,y:s[2]/100,z:s[3]/100,yaw:s[4]/1000,pitch:s[5]/1000,vx:s[6]/100,vz:s[7]/100,health:s[8],ammo:s[9],weaponId:s[10],kills:s[11],deaths:s[12],alive:(s[13]&1)!==0,connected:(s[13]&2)!==0};}
function angle(a:number,b:number,t:number):number{return a+Math.atan2(Math.sin(b-a),Math.cos(b-a))*t;}
export function sampleReplayAtTick(replay:ReplayFile,requested:number):ReplayPlaybackFrame{
 const frames=replay.frames;if(!frames.length)return{tick:0,players:[],redScore:0,blueScore:0,remainingSeconds:0};
 const tick=Math.max(0,Math.min(replay.durationTicks,requested));let lo=0,hi=frames.length-1;
 while(lo<=hi){const m=(lo+hi)>>1;if(frames[m]!.tick<=tick)lo=m+1;else hi=m-1;}
 const before=frames[Math.max(0,hi)]!,after=frames[Math.min(frames.length-1,Math.max(0,hi+1))]!;
 const span=Math.max(1,after.tick-before.tick),t=before.tick===after.tick?0:Math.max(0,Math.min(1,(tick-before.tick)/span));
 const left=new Map(before.players.map(s=>[s[0],s])),right=new Map(after.players.map(s=>[s[0],s]));
 const info=new Map(replay.players.map(p=>[p.id,p])),ids=new Set([...left.keys(),...right.keys()]),players:ReplayPlaybackPlayer[]=[];
 for(const id of ids){const p=info.get(id),a=left.get(id)??right.get(id),b=right.get(id)??a;if(!p||tick<(p.joinedAtTick??0)||!a||!b)continue;
  const x=decode(a,p),y=decode(b,p),discrete=t<.5?x:y;
  players.push({...discrete,x:x.x+(y.x-x.x)*t,y:x.y+(y.y-x.y)*t,z:x.z+(y.z-x.z)*t,yaw:angle(x.yaw,y.yaw,t),pitch:x.pitch+(y.pitch-x.pitch)*t,vx:x.vx+(y.vx-x.vx)*t,vz:x.vz+(y.vz-x.vz)*t});
 }
 const state=t<.5?before:after;return{tick,players,redScore:state.redScore??0,blueScore:state.blueScore??0,remainingSeconds:state.remainingSeconds??0};
}
export class ReplayPlayer{
 private tickValue=0;private speedValue=1;private playing=false;readonly durationTicks:number;
 constructor(readonly replay:ReplayFile){this.durationTicks=Math.max(replay.durationTicks,replay.frames.length?replay.frames[replay.frames.length-1]!.tick:0);}
 get currentTick():number{return this.tickValue;}get currentSeconds():number{return this.tickValue/this.replay.header.tickRate;}
 get durationSeconds():number{return this.durationTicks/this.replay.header.tickRate;}get speed():number{return this.speedValue;}get isPlaying():boolean{return this.playing;}
 play():void{if(this.tickValue>=this.durationTicks)this.tickValue=0;this.playing=true;}pause():void{this.playing=false;}toggle():void{this.playing?this.pause():this.play();}
 setSpeed(speed:number):void{this.speedValue=[.25,.5,1,2,4].reduce((best,v)=>Math.abs(v-speed)<Math.abs(best-speed)?v:best,1);}
 seek(seconds:number):ReplayPlaybackFrame{this.tickValue=Math.max(0,Math.min(this.durationTicks,(Number.isFinite(seconds)?seconds:0)*this.replay.header.tickRate));if(this.tickValue>=this.durationTicks)this.playing=false;return this.getFrame();}
 advance(delta:number):ReplayPlaybackFrame{if(this.playing&&Number.isFinite(delta)&&delta>0){this.tickValue=Math.min(this.durationTicks,this.tickValue+Math.min(delta,.25)*this.replay.header.tickRate*this.speedValue);if(this.tickValue>=this.durationTicks)this.playing=false;}return this.getFrame();}
 getFrame():ReplayPlaybackFrame{return sampleReplayAtTick(this.replay,this.tickValue);}
 getEventsBetween(from:number,to:number):ReplayEvent[]{const events=this.replay.events;if(to<=from||!events.length)return[];let lo=0,hi=events.length;while(lo<hi){const m=(lo+hi)>>1;if(events[m]!.tick<=from)lo=m+1;else hi=m;}const start=lo;while(lo<events.length&&events[lo]!.tick<=to)lo++;return events.slice(start,lo);}
 getTimelineMarkers():ReplayTimelineMarker[]{const out:ReplayTimelineMarker[]=[];for(const e of this.replay.events){if(e.type==="kill")out.push({tick:e.tick,type:"kill",playerId:e.attackerId,otherPlayerId:e.victimId});else if(e.type==="death")out.push({tick:e.tick,type:"death",playerId:e.playerId,otherPlayerId:e.attackerId});}return out;}
}
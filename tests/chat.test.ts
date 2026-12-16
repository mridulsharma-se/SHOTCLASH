import { describe, it, expect } from "vitest";
import { ChatService, canReceive, filterProfanity } from "../server/src/ChatService";
import type { ChatPeer, ChatMessage } from "../shared/chat";
const a: ChatPeer = {sessionId:"a",name:"Alpha",connected:true,team:0,partyId:"p",alive:false};
const b: ChatPeer = {sessionId:"b",name:"Bravo",connected:true,team:0,partyId:"q",alive:true};
describe("chat", () => {
 it("isolates team, party and dead senders", () => {
   expect(canReceive(a,b,"global",true)).toBe(false);
   expect(canReceive(a,b,"team",false)).toBe(true);
   expect(canReceive(a,b,"party",false)).toBe(false);
   expect(canReceive(a,{...b,team:1},"team",false)).toBe(false);
   expect(canReceive(a,{...b,partyId:"p",alive:false},"party",true)).toBe(true);
 });
 it("filters whole words", () => expect(filterProfanity("shit happens in a cockpit")).toBe("**** happens in a cockpit"));
 it("validates, limits, deduplicates and verifies report evidence", () => {
   const events: {id:string;type:string;payload:unknown}[] = [];
   const clients = [a,b].map(p => ({sessionId:p.sessionId,send:(type:string,payload:unknown)=>events.push({id:p.sessionId,type,payload})}));
   const reports: unknown[] = [];
   const chat = new ChatService({peers:()=>[a,b],clients:()=>clients,channels:()=>["global","team"],restrictDead:()=>false},()=>1000,r=>reports.push(r));
   chat.send(clients[0],{channel:"party",text:"secret"});
   chat.send(clients[0],{channel:"global",text:"hello",name:"Fake"});
   chat.send(clients[0],{channel:"global",text:" HELLO "});
   chat.send(clients[0],{channel:"global",text:123});
   chat.send(clients[0],{channel:"global",text:"another"});
   const sent = events.filter(e=>e.type==="chat:message");
   expect(sent).toHaveLength(2);
   const m = sent[0].payload as ChatMessage;
   expect(m.name).toBe("Alpha");
   chat.report(clients[1],{messageId:m.id,reason:"spam"});
   chat.report(clients[1],{messageId:m.id,reason:"spam"});
   chat.report(clients[0],{messageId:m.id,reason:"spam"});
   expect(reports).toHaveLength(1);
 });
});

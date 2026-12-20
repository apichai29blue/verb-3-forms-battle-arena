const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const PORT = process.env.PORT || 3000;
app.use(express.static("public"));

const VERBS = [
  {v1:"become",v2:"became",v3:"become",th:"กลายเป็น"},
  {v1:"break",v2:"broke",v3:"broken",th:"แตก หัก พัง"},
  {v1:"build",v2:"built",v3:"built",th:"สร้าง"},
  {v1:"come",v2:"came",v3:"come",th:"มา"},
  {v1:"do",v2:"did",v3:"done",th:"ทำ"},
  {v1:"eat",v2:"ate",v3:"eaten",th:"กิน"},
  {v1:"buy",v2:"bought",v3:"bought",th:"ซื้อ"},
  {v1:"cut",v2:"cut",v3:"cut",th:"ตัด"},
  {v1:"begin",v2:"began",v3:"begun",th:"เริ่มต้น"},
  {v1:"drink",v2:"drank",v3:"drunk",th:"ดื่ม"}
];
const rooms = new Map();
const MAX_PLAYERS = 40;
const START_HP = 100;
const DAMAGE = 20;
const TOTAL_QUESTIONS = 10;

function code(){ return crypto.randomBytes(3).toString("hex").toUpperCase(); }
function cleanName(s){ return String(s || "Player").replace(/[<>]/g,"").trim().slice(0,18) || "Player"; }
function shuffle(a){ const x=[...a]; for(let i=x.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[x[i],x[j]]=[x[j],x[i]];} return x; }
function makeQuestion(v, i){
  const mode = i % 4;
  let prompt, answer, choices;
  if(mode===0){ prompt=`What is the V2 of "${v.v1.toUpperCase()}"?`; answer=v.v2; choices=[v.v2,...shuffle(VERBS.map(x=>x.v2).filter(x=>x!==v.v2)).slice(0,3)];}
  else if(mode===1){ prompt=`What is the V3 of "${v.v1.toUpperCase()}"?`; answer=v.v3; choices=[v.v3,...shuffle(VERBS.map(x=>x.v3).filter(x=>x!==v.v3)).slice(0,3)];}
  else if(mode===2){ prompt=`Complete: ${v.v1.toUpperCase()} – ${v.v2.toUpperCase()} – ____`; answer=v.v3; choices=[v.v3,...shuffle(VERBS.map(x=>x.v3).filter(x=>x!==v.v3)).slice(0,3)];}
  else { prompt=`"${v.th}" means which verb?`; answer=v.v1; choices=[v.v1,...shuffle(VERBS.map(x=>x.v1).filter(x=>x!==v.v1)).slice(0,3)];}
  return {id:i+1,prompt,answer,choices:shuffle([...new Set(choices)]),explain:`${v.v1} – ${v.v2} – ${v.v3} (${v.th})`};
}
function publicRoom(room){
  const players=[...room.players.values()].map(p=>({id:p.id,name:p.name,hp:p.hp,score:p.score,alive:p.alive,host:p.id===room.hostId}));
  return {code:room.code,status:room.status,round:room.round,total:TOTAL_QUESTIONS,players,hostId:room.hostId,question:room.status==="playing"?{id:room.question.id,prompt:room.question.prompt,choices:room.question.choices}:null,deadline:room.deadline,winner:room.winner||null};
}
function broadcast(room){io.to(room.code).emit("room:update",publicRoom(room));}
function endGame(room, reason){
  if(room.status==="finished") return;
  room.status="finished";
  const alive=[...room.players.values()].filter(p=>p.alive);
  const pool=alive.length?alive:[...room.players.values()];
  pool.sort((a,b)=>b.score-a.score || b.hp-a.hp);
  room.winner=pool[0]?{id:pool[0].id,name:pool[0].name,score:pool[0].score}:null;
  room.endReason=reason;
  if(room.timer) clearTimeout(room.timer);
  io.to(room.code).emit("game:over",{winner:room.winner,reason,leaderboard:leaderboard(room)});
  broadcast(room);
}
function leaderboard(room){
  return [...room.players.values()].sort((a,b)=>Number(b.alive)-Number(a.alive)||b.score-a.score||b.hp-a.hp)
    .map((p,i)=>({rank:i+1,name:p.name,score:p.score,hp:p.hp,alive:p.alive}));
}
function advance(room){
  if(room.status!=="playing")return;
  if(room.timer)clearTimeout(room.timer);
  const alive=[...room.players.values()].filter(p=>p.alive);
  if(alive.length<=1){endGame(room,"เหลือผู้เล่นคนสุดท้าย");return;}
  if(room.round>=TOTAL_QUESTIONS){endGame(room,"ครบ 10 คำถาม");return;}
  room.round++;
  const v=VERBS[(room.round-1)%VERBS.length];
  room.question=makeQuestion(v,room.round-1);
  room.answered=new Set();
  room.questionClosed=false;
  room.deadline=Date.now()+18000;
  broadcast(room);
  room.timer=setTimeout(()=>{
    if(room.status!=="playing")return;
    room.questionClosed=true;
    io.to(room.code).emit("question:result",{answer:room.question.answer,explain:room.question.explain,message:"หมดเวลาตอบคำถาม!"});
    setTimeout(()=>advance(room),2600);
  },18000);
}
function removePlayer(socket){
  const room=rooms.get(socket.data.roomCode);
  if(!room)return;
  room.players.delete(socket.id);
  socket.leave(room.code);
  if(room.hostId===socket.id){
    const next=room.players.values().next().value;
    room.hostId=next?next.id:null;
  }
  if(room.players.size===0){if(room.timer)clearTimeout(room.timer);rooms.delete(room.code);return;}
  if(room.status==="playing" && [...room.players.values()].filter(p=>p.alive).length<=1)endGame(room,"เหลือผู้เล่นคนสุดท้าย");
  else broadcast(room);
}
io.on("connection",socket=>{
  socket.on("room:create",({name},cb=()=>{})=>{
    let c;do{c=code()}while(rooms.has(c));
    const room={code:c,hostId:socket.id,status:"waiting",round:0,players:new Map(),question:null,answered:new Set(),questionClosed:false,timer:null,deadline:null,winner:null};
    room.players.set(socket.id,{id:socket.id,name:cleanName(name),hp:START_HP,score:0,alive:true});
    rooms.set(c,room);socket.join(c);socket.data.roomCode=c;
    cb({ok:true,room:publicRoom(room)});broadcast(room);
  });
  socket.on("room:join",({code:c,name},cb=()=>{})=>{
    c=String(c||"").trim().toUpperCase();const room=rooms.get(c);
    if(!room)return cb({ok:false,error:"ไม่พบห้องนี้ กรุณาตรวจสอบรหัสห้อง"});
    if(room.status!=="waiting")return cb({ok:false,error:"เกมเริ่มไปแล้ว ไม่สามารถเข้าร่วมได้"});
    if(room.players.size>=MAX_PLAYERS)return cb({ok:false,error:"ห้องเต็มแล้ว (สูงสุด 40 คน)"});
    if([...room.players.values()].some(p=>p.name.toLowerCase()===cleanName(name).toLowerCase()))return cb({ok:false,error:"ชื่อนี้มีคนใช้แล้ว กรุณาเลือกชื่ออื่น"});
    room.players.set(socket.id,{id:socket.id,name:cleanName(name),hp:START_HP,score:0,alive:true});
    socket.join(c);socket.data.roomCode=c;cb({ok:true,room:publicRoom(room)});broadcast(room);
  });
  socket.on("game:start",(_,cb=()=>{})=>{
    const room=rooms.get(socket.data.roomCode);
    if(!room)return cb({ok:false,error:"ไม่พบห้อง"});
    if(room.hostId!==socket.id)return cb({ok:false,error:"เฉพาะเจ้าของห้องเท่านั้นที่เริ่มเกมได้"});
    if(room.players.size<2)return cb({ok:false,error:"ต้องมีผู้เล่นอย่างน้อย 2 คน"});
    if(room.status!=="waiting")return cb({ok:false,error:"เกมเริ่มแล้ว"});
    room.status="playing";room.round=0;room.players.forEach(p=>{p.hp=START_HP;p.score=0;p.alive=true;});
    cb({ok:true});advance(room);
  });
  socket.on("answer:submit",({questionId,answer,targetId},cb=()=>{})=>{
    const room=rooms.get(socket.data.roomCode);
    if(!room||room.status!=="playing")return cb({ok:false,error:"เกมยังไม่เริ่ม"});
    const player=room.players.get(socket.id);
    if(!player||!player.alive)return cb({ok:false,error:"คุณออกจากการแข่งขันแล้ว"});
    if(room.questionClosed||questionId!==room.question.id||room.answered.has(socket.id))return cb({ok:false,error:"คำถามนี้ปิดรับคำตอบแล้ว หรือคุณส่งคำตอบไปแล้ว"});
    room.answered.add(socket.id);
    const correct=String(answer||"").toLowerCase()===room.question.answer.toLowerCase();
    let damage=0,targetName=null;
    if(correct){
      const secondsLeft=Math.max(0,(room.deadline-Date.now())/1000);
      player.score+=10+Math.floor(secondsLeft/6);
      if(targetId && targetId!==socket.id){
        const target=room.players.get(targetId);
        if(target&&target.alive){damage=DAMAGE;target.hp=Math.max(0,target.hp-damage);targetName=target.name;if(target.hp===0)target.alive=false;}
      }
    }
    cb({ok:true,correct,answer:room.question.answer,explain:room.question.explain,damage,targetName,score:player.score});
    io.to(room.code).emit("battle:event",{attacker:player.name,target:targetName,damage,correct,attackerId:player.id});
    if([...room.players.values()].filter(p=>p.alive).length<=1){broadcast(room);endGame(room,"เหลือผู้เล่นคนสุดท้าย");return;}
    if([...room.players.values()].filter(p=>p.alive && !room.answered.has(p.id)).length===0){
      room.questionClosed=true;
      if(room.timer)clearTimeout(room.timer);
      io.to(room.code).emit("question:result",{answer:room.question.answer,explain:room.question.explain,message:"ทุกคนตอบแล้ว!"});
      setTimeout(()=>advance(room),2500);
    } else broadcast(room);
  });
  socket.on("room:leave",()=>removePlayer(socket));
  socket.on("disconnect",()=>removePlayer(socket));
});
app.get("/health",(req,res)=>res.json({ok:true,rooms:rooms.size}));
server.listen(PORT,()=>console.log(`Verb Battle Arena running on ${PORT}`));

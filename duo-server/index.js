import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { randomInt } from 'node:crypto';

const PORT = Number(process.env.PORT || 10000);
const rooms = new Map();
const server = createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, service: 'C QUEST DUO', rooms: rooms.size })); return; }
  res.writeHead(200, { 'content-type': 'text/plain' }); res.end('C QUEST DUO realtime server');
});
const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });
const code = () => String(randomInt(100000, 1000000));
const safeName = value => String(value || 'Student').trim().replace(/[<>\r\n]/g, '').slice(0, 24) || 'Student';
const send = (ws, data) => { if (ws.readyState === 1) ws.send(JSON.stringify(data)); };
const snapshot = room => room.players.map(p => ({ name: p.name, progress: p.progress || 0, total: p.total || 70 }));
function broadcast(room, data) { for (const p of room.players) send(p.ws, data); }
function system(text) { return { system: true, text, at: Date.now() }; }
function cleanup(room) { if (!room.players.length) rooms.delete(room.code); }
function detach(ws) {
  const room = ws.room; if (!room) return;
  room.players = room.players.filter(p => p.ws !== ws);
  broadcast(room, { type: 'left', players: snapshot(room) });
  broadcast(room, { type: 'system', message: system(`${ws.playerName || 'A player'} left the room.`) });
  cleanup(room); ws.room = null;
}
wss.on('connection', ws => {
  ws.on('message', raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'error', message: 'Invalid message.' }); }
    if (msg.type === 'create' || msg.type === 'join') {
      if (ws.room) return send(ws, { type: 'error', message: 'You are already in a room.' });
      let room;
      if (msg.type === 'create') {
        let id; do { id = code(); } while (rooms.has(id));
        room = { code: id, players: [], messages: [], race: null };
        rooms.set(id, room);
      } else room = rooms.get(String(msg.code || '').trim().toUpperCase());
      if (!room) return send(ws, { type: 'error', message: 'Room not found. Check the code and try again.' });
      if (room.players.length >= 2) return send(ws, { type: 'error', message: 'This room already has two players.' });
      const player = { ws, name: safeName(msg.name), progress: 0, total: 70 };
      room.players.push(player); ws.room = room; ws.playerName = player.name;
      room.messages.push(system(`${player.name} joined the room.`));
      send(ws, { type: 'joined', code: room.code, players: snapshot(room), messages: room.messages, race: room.race });
      broadcast(room, { type: 'room', players: snapshot(room), race: room.race });
      if (room.players.length === 2) broadcast(room, { type: 'system', message: system('Both players are here. Let the study session begin!') });
      return;
    }
    const room = ws.room;
    if (!room) return send(ws, { type: 'error', message: 'Join a room first.' });
    if (msg.type === 'chat') {
      const text = String(msg.text || '').trim().slice(0, 500);
      if (!text) return;
      const message = { name: ws.playerName, text, at: Date.now() };
      room.messages.push(message); room.messages = room.messages.slice(-150);
      broadcast(room, { type: 'chat', message });
    } else if (msg.type === 'startRace') {
      if (room.players.length !== 2) return send(ws, { type: 'error', message: 'Both players must be in the room.' });
      room.race = { mode: msg.mode === 'syllabus' ? 'syllabus' : 'program', challengeId: Math.max(1, Math.min(10000, Number(msg.challengeId) || 1)), title: String(msg.title || 'Program challenge').slice(0, 80), status: 'running', startedAt: Date.now(), results: [], winner: null };
      broadcast(room, { type: 'race', race: room.race });
      broadcast(room, { type: 'system', message: system(`${ws.playerName} started a ${room.race.mode} race!`) });
    } else if (msg.type === 'submitCode') {
      if (!room.race || room.race.status !== 'running' || room.race.mode !== 'program') return send(ws, { type: 'error', message: 'There is no active program race.' });
      if (Number(msg.challengeId) !== Number(room.race.challengeId)) return send(ws, { type: 'error', message: 'This submission is for a different challenge.' });
      if (msg.passed !== true) return send(ws, { type: 'error', message: 'The sample test has not passed yet.' });
      if (room.race.results.some(r => r.name === ws.playerName && r.passed)) return send(ws, { type: 'error', message: 'Your correct submission is already recorded.' });
      room.race.results.push({ name: ws.playerName, passed: true, submittedAt: Date.now() });
      room.race.status = 'finished';
      room.race.winner = ws.playerName;
      broadcast(room, { type: 'race', race: room.race });
      broadcast(room, { type: 'system', message: system(`Correct solution submitted! Winner: ${room.race.winner}`) });
    } else if (msg.type === 'finishRace') {
      if (!room.race || room.race.status !== 'running') return send(ws, { type: 'error', message: 'There is no active race.' });
      const progress = Math.max(0, Math.min(10000, Number(msg.progress) || 0));
      const total = Math.max(1, Math.min(10000, Number(msg.total) || 70));
      const existing = room.race.results.find(r => r.name === ws.playerName);
      if (existing) { existing.progress = progress; existing.total = total; }
      else room.race.results.push({ name: ws.playerName, progress, total, finishedAt: Date.now() });
      if (room.race.mode === 'program') { room.race.status = 'finished'; room.race.winner = ws.playerName; }
      else if (progress >= total) { room.race.status = 'finished'; room.race.winner = ws.playerName; }
      else if (room.race.results.length === 2) { room.race.status = 'finished'; room.race.winner = room.race.results[0].progress === room.race.results[1].progress ? 'Tie' : room.race.results.slice().sort((a,b)=>b.progress-a.progress)[0].name; }
      broadcast(room, { type: 'race', race: room.race });
      if (room.race.status === 'finished') broadcast(room, { type: 'system', message: system(`Race finished! Winner: ${room.race.winner}`) });
    } else if (msg.type === 'leave') { detach(ws); }
  });
  ws.on('close', () => detach(ws));
});
setInterval(() => { for (const room of rooms.values()) for (const p of room.players) if (p.ws.readyState !== 1) detach(p.ws); }, 30000).unref();
server.listen(PORT, '0.0.0.0', () => console.log(`C QUEST DUO listening on ${PORT}`));

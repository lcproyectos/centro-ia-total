const express = require('express');
const cors = require('cors');
const QRCode = require('qrcode');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} = require('@whiskeysockets/baileys');

const app = express();
app.use(cors());
app.use(express.json());

let estado = {
  qrDataUrl: null,
  conectado: false,
  numero: null,
  ultimoError: null,
  servidoresGPU: [],
  modeloActivo: 'auto',
  historial: []
};

async function generarTexto(mensajes) {
  for (const url of estado.servidoresGPU) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(url + '/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: estado.modeloActivo === 'auto' ? 'openset-llm' : estado.modeloActivo,
          messages: mensajes,
          temperature: 0.7
        }),
        signal: controller.signal
      });
      clearTimeout(timeout);
      if (res.ok) {
        const data = await res.json();
        const texto = data.choices?.[0]?.message?.content;
        if (texto) return { texto, origen: 'Tu Servidor Privado' };
      }
    } catch (e) {}
  }

  try {
    const textEndpoint = 'https://' + 'text.pollinations.ai' + '/openai';
    const res = await fetch(textEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'openai', messages: mensajes })
    });
    if (res.ok) {
      const data = await res.json();
      const texto = data.choices?.[0]?.message?.content;
      if (texto) return { texto, origen: 'Nube 24/7' };
    }
  } catch (e) {}

  return { texto: '⚠️ Sin conexión con los modelos. Intenta de nuevo.', origen: 'sistema' };
}

async function generarImagenUrl(prompt) {
  for (const gpuUrl of estado.servidoresGPU) {
    try {
      const res = await fetch(gpuUrl + '/api/imagen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.image_url) return data.image_url;
      }
    } catch (e) {}
  }
  const encoded = encodeURIComponent(prompt);
  return 'https://' + 'image.pollinations.ai' + '/prompt/' + encoded + '?width=1024&height=1024&nologo=true&seed=' + Date.now();
}

async function generarVideoUrl(prompt) {
  for (const gpuUrl of estado.servidoresGPU) {
    try {
      const res = await fetch(gpuUrl + '/api/video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.video_url) return data.video_url;
      }
    } catch (e) {}
  }
  const encoded = encodeURIComponent(prompt);
  return 'https://' + 'video.pollinations.ai' + '/prompt/' + encoded + '?model=seedance';
}

async function iniciarWhatsApp() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        estado.qrDataUrl = await QRCode.toDataURL(qr);
        estado.conectado = false;
        estado.ultimoError = null;
      }
      if (connection === 'open') {
        estado.conectado = true;
        estado.qrDataUrl = null;
        estado.numero = sock.user?.id?.split(':')[0];
      }
      if (connection === 'close') {
        estado.ultimoError = lastDisconnect?.error?.message || 'Desconectado';
        const reconectar = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
        if (reconectar) setTimeout(iniciarWhatsApp, 5000);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
      const m = messages[0];
      if (!m.message || m.key.remoteJid === 'status@broadcast') return;
      if (m.message?.protocolMessage || m.message?.senderKeyDistributionMessage) return;

      const jid = m.key.remoteJid;
      const texto = (m.message.conversation || m.message.extendedTextMessage?.text || '').trim();
      if (!texto || texto.startsWith('🤖')) return;

      if (texto.startsWith('/servidor ')) {
        const nuevaUrl = texto.replace('/servidor ', '').trim().replace(/\/$/, '');
        estado.servidoresGPU.unshift(nuevaUrl);
        await sock.sendMessage(jid, { text: '🤖 ✅ Servidor conectado como prioridad 1:\n' + nuevaUrl });
        return;
      }

      if (texto.startsWith('/modelo ')) {
        estado.modeloActivo = texto.replace('/modelo ', '').trim();
        await sock.sendMessage(jid, { text: '🤖 ✅ Modelo activo: *' + estado.modeloActivo + '*' });
        return;
      }

      if (texto === '/estado') {
        await sock.sendMessage(jid, { text: '🤖 *Estado*\n• Modelo: ' + estado.modeloActivo + '\n• Servidores privados: ' + estado.servidoresGPU.length });
        return;
      }

      if (texto.startsWith('/imagen ')) {
        const prompt = texto.replace('/imagen ', '').trim();
        await sock.sendMessage(jid, { text: '🤖 🎨 Creando imagen...' });
        try {
          const imgUrl = await generarImagenUrl(prompt);
          const imgRes = await fetch(imgUrl);
          const imgBuffer = Buffer.from(await imgRes.arrayBuffer());
          await sock.sendMessage(jid, { image: imgBuffer, caption: '🤖 🖼️ ' + prompt });
        } catch (err) {
          await sock.sendMessage(jid, { text: '🤖 ⚠️ No se pudo descargar la imagen: ' + err.message });
        }
        return;
      }

      if (texto.startsWith('/video ')) {
        const prompt = texto.replace('/video ', '').trim();
        await sock.sendMessage(jid, { text: '🤖 🎬 Creando video (tarda ~1 min)...' });
        try {
          const vidUrl = await generarVideoUrl(prompt);
          const vidRes = await fetch(vidUrl);
          const vidBuffer = Buffer.from(await vidRes.arrayBuffer());
          await sock.sendMessage(jid, { video: vidBuffer, caption: '🤖 🎥 ' + prompt });
        } catch (err) {
          await sock.sendMessage(jid, { text: '🤖 ⚠️ No se pudo generar el video: ' + err.message });
        }
        return;
      }

      estado.historial.push({ role: 'user', content: texto });
      if (estado.historial.length > 12) estado.historial.shift();

      const resp = await generarTexto([
        { role: 'system', content: 'Eres un agente IA personal experto en cine de acción, guiones y programación. Responde en español.' },
        ...estado.historial
      ]);
      estado.historial.push({ role: 'assistant', content: resp.texto });
      await sock.sendMessage(jid, { text: '🤖 _[' + resp.origen + ']_\n' + resp.texto });
    });
  } catch (err) {
    estado.ultimoError = err.message;
    setTimeout(iniciarWhatsApp, 5000);
  }
}

app.get('/', (req, res) => {
  if (estado.conectado) {
    res.send('<h2>✅ WhatsApp Conectado (' + estado.numero + ')</h2><p>Servidores en cascada: ' + estado.servidoresGPU.length + '</p>');
  } else if (estado.qrDataUrl) {
    res.send('<h2>📱 Escanea este QR con tu WhatsApp</h2><img src="' + estado.qrDataUrl + '" style="width:280px;"/>');
  } else {
    res.send('<h2>⏳ Generando QR... recarga en 5 segundos.</h2><p style="color:gray;">Estado: ' + (estado.ultimoError || 'Conectando con WhatsApp Web...') + '</p>');
  }
});

app.post('/api/chat', async (req, res) => {
  const { messages, command, prompt } = req.body;
  if (command === 'imagen') return res.json({ url: await generarImagenUrl(prompt) });
  if (command === 'video') return res.json({ url: await generarVideoUrl(prompt) });
  res.json(await generarTexto(messages));
});

app.post('/api/config', (req, res) => {
  if (req.body.gpuUrl) estado.servidoresGPU.unshift(req.body.gpuUrl.replace(/\/$/, ''));
  if (req.body.modelo) estado.modeloActivo = req.body.modelo;
  res.json({ ok: true, estado });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('Servidor listo en puerto', PORT);
  iniciarWhatsApp();
});

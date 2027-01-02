const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8080;

const pastaRaiz = path.join(__dirname, '..', '..');
const pastaAssetsAcoes = path.join(pastaRaiz, 'app', 'assets', 'acoes');
const pastaStorageExterna = process.resourcesPath
  ? path.join(process.resourcesPath, 'storage')
  : path.resolve(pastaRaiz).includes('app.asar')
    ? path.join(__dirname, '..', '..', '..', 'storage')
    : null;

function resolverCaminhoGifts() {
  const candidatos = [
    process.resourcesPath ? path.join(process.resourcesPath, 'storage', 'gifts.json') : null,
    path.join(__dirname, '..', '..', '..', 'storage', 'gifts.json'),
    path.join(__dirname, '..', 'storage', 'gifts.json')
  ];
  return (
    candidatos.find((p) => p && fs.existsSync(p)) ||
    path.join(__dirname, '..', 'storage', 'gifts.json')
  );
}

let caminhoGifts = resolverCaminhoGifts();
const caminhoUsers = path.join(__dirname, '..', 'storage', 'users.json');
const pastaEstadosSalas = path.join(__dirname, '..', 'storage', 'estados');

const caminhoLogin = path.join(pastaRaiz, 'app', 'panel', 'login.html');
const caminhoPainel = path.join(pastaRaiz, 'app', 'panel', 'painel.html');
const caminhoOverlay = path.join(pastaRaiz, 'app', 'overlays', 'overlay-teste.html');
const caminhoTopLikes = path.join(pastaRaiz, 'app', 'overlays', 'top-likes.html');
const caminhoTopCoins = path.join(pastaRaiz, 'app', 'overlays', 'top-coins.html');
const caminhoTopCombo = path.join(pastaRaiz, 'app', 'overlays', 'top-combo.html');
const caminhoTopGift = path.join(pastaRaiz, 'app', 'overlays', 'top-gift.html');
const caminhoOverlayAcoes = path.join(pastaRaiz, 'app', 'overlays', 'acoes.html');

const TEMPO_PADRAO_SEGUNDOS = 60;

const NOMES_SIMULADOS = [
  'lucas_play', 'ana_silva', 'pedro_br', 'gabi_games', 'rafa_oficial',
  'matheus.xp', 'julia_live', 'bruno_gamer', 'larissa_m', 'diego_ff',
  'camila_ok', 'thiago_tv', 'mari_santos', 'felipe_fps', 'leticia_r',
  'gustavo_gg', 'bianca_fc', 'vitor_h', 'amanda_l', 'caio_live'
];

const sessoes = new Map();
const salas = new Map();
const timersSaveSala = new Map();
const timersBroadcastLikes = new Map();

function numeroFinito(valor, fallback = 0) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : fallback;
}

function agendarBroadcastLikes(sala, intervaloMs = 150) {
  if (timersBroadcastLikes.has(sala.id)) return;
  const timer = setTimeout(() => {
    timersBroadcastLikes.delete(sala.id);
    enviarParaSala(sala, { tipo: 'top_likes', lista: sala.tops.curtidas });
    enviarStats(sala);
  }, intervaloMs);
  timersBroadcastLikes.set(sala.id, timer);
}

function cancelarBroadcastLikes(salaId) {
  if (timersBroadcastLikes.has(salaId)) {
    clearTimeout(timersBroadcastLikes.get(salaId));
    timersBroadcastLikes.delete(salaId);
  }
}

function gerarHashSenha(senha, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verificarSenha(senha, hashSalvo) {
  if (!hashSalvo || !hashSalvo.includes(':')) return false;
  const [salt, hashOriginal] = hashSalvo.split(':');
  if (!salt || !hashOriginal) return false;
  const hashAtual = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  const bufOriginal = Buffer.from(hashOriginal, 'hex');
  const bufAtual = Buffer.from(hashAtual, 'hex');
  if (bufOriginal.length !== bufAtual.length) return false;
  return crypto.timingSafeEqual(bufOriginal, bufAtual);
}

function gerarIdCurto() {
  return crypto.randomBytes(6).toString('hex');
}

function carregarUsuarios() {
  try {
    if (!fs.existsSync(caminhoUsers)) return [];
    const lista = JSON.parse(fs.readFileSync(caminhoUsers, 'utf8'));
    return Array.isArray(lista) ? lista : [];
  } catch (erro) {
    console.error('Erro ao ler users.json:', erro.message);
    return [];
  }
}

function salvarUsuarios(lista) {
  try {
    const pasta = path.dirname(caminhoUsers);
    if (!fs.existsSync(pasta)) fs.mkdirSync(pasta, { recursive: true });
    fs.writeFileSync(caminhoUsers, JSON.stringify(lista, null, 2), 'utf8');
  } catch (erro) {
    console.error('Erro ao salvar users.json:', erro.message);
  }
}

function garantirAdminInicial() {
  const emailAdmin = String(process.env.ADMIN_EMAIL || '').toLowerCase().trim();
  const senhaAdmin = String(process.env.ADMIN_PASSWORD || '');

  if (!emailAdmin || !senhaAdmin) {
    console.warn('[AUTH] Defina ADMIN_EMAIL e ADMIN_PASSWORD nas variáveis de ambiente para criar a conta admin inicial.');
    return;
  }

  const usuarios = carregarUsuarios();
  if (!usuarios.some((u) => u.email === emailAdmin)) {
    usuarios.push({
      id: gerarIdCurto(),
      nome: 'Sei Lá (Admin)',
      tiktok: 'seilamcpe1',
      email: emailAdmin,
      salaId: 'seila-admin',
      isAdmin: true,
      senhaHash: gerarHashSenha(senhaAdmin),
      criadoEm: new Date().toISOString()
    });
    salvarUsuarios(usuarios);
    console.log(`[AUTH] Conta admin inicial criada para ${emailAdmin}`);
  }
}

function usuarioPublico(u) {
  return {
    id: u.id,
    nome: u.nome,
    tiktok: u.tiktok,
    email: u.email,
    salaId: u.salaId,
    isAdmin: Boolean(u.isAdmin)
  };
}

function carregarGifts() {
  try {
    caminhoGifts = resolverCaminhoGifts();
    if (!fs.existsSync(caminhoGifts)) {
      console.error(`[GIFTS] Arquivo não encontrado em: ${caminhoGifts}`);
      return {};
    }
    const conteudo = fs.readFileSync(caminhoGifts, 'utf8').replace(/^\uFEFF/, '');
    const dados = JSON.parse(conteudo);
    const total = dados && typeof dados === 'object' ? Object.keys(dados).length : 0;
    console.log(`[GIFTS] ${total} presentes carregados de: ${caminhoGifts}`);
    return dados;
  } catch (erro) {
    console.error('Erro ao ler gifts.json:', erro.message);
    return {};
  }
}

let giftsCache = carregarGifts();

function normalizarIconeLocal(iconeBruto) {
  let s = String(iconeBruto || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('./')) s = s.slice(2);
  if (s.startsWith('/assets/')) return s;
  if (s.startsWith('assets/')) return `/${s}`;
  if (s.startsWith('/icons/')) return `/assets${s}`;
  if (s.startsWith('icons/')) return `/assets/${s}`;
  if (s.startsWith('/')) return s;
  return `/assets/icons/${s}`;
}

function obterMoedasPresente(item) {
  return Number(item?.moedas ?? item?.segundos ?? 1) || 1;
}

function classificarCategoria(item) {
  const cat = (item?.categoria || '').toLowerCase();
  if (cat === 'popular' || cat === 'epico' || cat === 'avancado') return cat;
  const moedas = obterMoedasPresente(item);
  if (moedas <= 10) return 'popular';
  if (moedas <= 299) return 'epico';
  return 'avancado';
}

function normalizarPresenteParaPainel(item) {
  const cat = classificarCategoria(item);
  return {
    ...item,
    categoria: cat,
    moedas: obterMoedasPresente(item)
  };
}

function montarPayloadCronometro(sala) {
  const c = sala?.cronometro || {};
  return {
    segundos: Math.max(0, numeroFinito(c.segundos, TEMPO_PADRAO_SEGUNDOS)),
    travado: Boolean(c.travado),
    modoInfinito: Boolean(c.modoInfinito),
    pausado: Boolean(c.pausado)
  };
}

function sortearEntre(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function criarStatsVazio() {
  return {
    espectadores: 0,
    likes: 0,
    diamantes: 0,
    presentes: 0,
    seguidores: 0,
    recentes: []
  };
}

function criarEstiloPadrao() {
  return {
    fonte: "'Fredoka', 'Segoe UI', sans-serif",
    tamanho: 48,
    corTexto: '#ffffff',
    corFundo: '#2563eb',
    corBorda: '#60a5fa',
    opacidadeFundo: 100,
    bordaArredondada: 16,
    mostrarFundo: true
  };
}

function criarRegrasTempoPadrao() {
  return {
    segundosPorMoeda: 1,
    segundosPorSeguidor: 1
  };
}

function criarConfigTopsPadrao() {
  return {
    likes: {
      quantidade: 10,
      largura: 271,
      alturaCard: 72,
      espaco: 2,
      avatarSize: 36,
      nomeSize: 13,
      nomeOffsetY: 6,
      opacidade: 79,
      fonte: "'Fredoka', 'Outfit', sans-serif",
      mostrarAura: true,
      corTop1: '#fbbf24',
      corNeon: '#ff2e93',
      corTexto: '#f8fafc',
      corValor: '#ffffff'
    },
    coins: {
      quantidade: 10,
      largura: 271,
      alturaCard: 72,
      espaco: 2,
      avatarSize: 36,
      nomeSize: 13,
      nomeOffsetY: 6,
      opacidade: 79,
      fonte: "'Fredoka', 'Outfit', sans-serif",
      mostrarAura: true,
      corTop1: '#fbbf24',
      corNeon: '#fde047',
      corTexto: '#f8fafc',
      corValor: '#fde68a'
    },
    combo: {
      titulo: 'TOP COMBO',
      mostrarTitulo: true,
      mostrarAvatar: true,
      mostrarGlow: true,
      mostrarFrufru: true,
      animacaoRetro: true,
      manterUltimoCombo: true,
      tempoOcultarSeg: 8,
      mostrarHistoricoMini: false,
      mostrarFundo: false,
      opacidade: 0,
      largura: 340,
      fonte: "'Fredoka', 'Outfit', sans-serif",
      corTitulo: '#fde047',
      corNumero: '#ffffff',
      corNome: '#f8fafc',
      corGlow: '#f59e0b',
      corNeon: '#ff2e93'
    }
  };
}

function mesclarConfigTops(atual, novo) {
  const padrao = criarConfigTopsPadrao();
  const baseLikes = { ...padrao.likes, ...(atual?.likes || {}) };
  const baseCoins = { ...padrao.coins, ...(atual?.coins || {}) };
  const baseCombo = { ...padrao.combo, ...(atual?.combo || {}) };

  if (novo && typeof novo === 'object') {
    if (novo.likes && typeof novo.likes === 'object') Object.assign(baseLikes, novo.likes);
    if (novo.coins && typeof novo.coins === 'object') Object.assign(baseCoins, novo.coins);
    if (novo.combo && typeof novo.combo === 'object') Object.assign(baseCombo, novo.combo);
  }

  return { likes: baseLikes, coins: baseCoins, combo: baseCombo };
}

function normalizarAcao(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const gatilhoTipo = ['gift', 'follow', 'like', 'chat', 'manual'].includes(String(a.gatilhoTipo || '').toLowerCase())
    ? String(a.gatilhoTipo).toLowerCase()
    : 'gift';

  return {
    id: String(a.id || `acao-${gerarIdCurto()}`),
    nome: String(a.nome || 'Ação sem nome').slice(0, 80),
    ativa: a.ativa !== false,
    tela: Math.max(1, Math.min(10, Number(a.tela) || 1)),
    prioridade: ['baixa', 'normal', 'alta'].includes(String(a.prioridade || '').toLowerCase())
      ? String(a.prioridade).toLowerCase()
      : 'normal',
    cooldownSeg: Math.max(0, Math.min(3600, Number(a.cooldownSeg) || 0)),
    comboFinalOnly: Boolean(a.comboFinalOnly),
    atalhoTeclado: String(a.atalhoTeclado || '').trim().toUpperCase().slice(0, 32),

    gatilhoTipo,
    giftId: String(a.giftId || '').trim(),
    giftNome: String(a.giftNome || '').trim(),
    moedasMin: Math.max(0, Number(a.moedasMin) || 0),
    metaLikes: Math.max(1, Number(a.metaLikes) || 100),
    palavraChave: String(a.palavraChave || '').trim().slice(0, 80),
    modoPalavra: a.modoPalavra === 'exato' ? 'exato' : 'contem',

    tipoMidia: ['imagem', 'gif', 'video'].includes(String(a.tipoMidia || '').toLowerCase())
      ? String(a.tipoMidia).toLowerCase()
      : 'imagem',
    midiaUrl: String(a.midiaUrl || '').trim(),
    audioUrl: String(a.audioUrl || '').trim(),
    volumeAudio: Math.max(0, Math.min(100, Number(a.volumeAudio ?? 100) || 100)),
    duracaoSeg: Math.max(1, Math.min(60, Number(a.duracaoSeg) || 4))
  };
}

function arquivoEstadoSala(salaId) {
  const seguro = String(salaId || 'padrao').replace(/[^a-zA-Z0-9_-]/g, '_') || 'padrao';
  return path.join(pastaEstadosSalas, `${seguro}.json`);
}

function carregarEstadoPersistido(salaId) {
  const arquivo = arquivoEstadoSala(salaId);
  try {
    if (!fs.existsSync(arquivo)) return null;
    const bruto = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
    return bruto && typeof bruto === 'object' ? bruto : null;
  } catch (erro) {
    console.error(`[SAVE][${salaId}] Erro ao ler estado:`, erro.message);
    return null;
  }
}

function salvarEstadoSalaAgora(sala) {
  const arquivo = arquivoEstadoSala(sala.id);
  try {
    fs.mkdirSync(pastaEstadosSalas, { recursive: true });
    const salvoEm = new Date().toISOString();
    const payload = {
      salaId: sala.id,
      usuarioAtual: sala.usuarioAtual || '',
      atualizadoEm: salvoEm,
      cronometro: montarPayloadCronometro(sala),
      acumuladorDecimal: numeroFinito(sala.acumuladorDecimal, 0),
      regrasTempo: sala.regrasTempo,
      estiloTimer: sala.estiloTimer,
      configTops: sala.configTops,
      statsLive: sala.statsLive,
      tops: sala.tops,
      acoes: sala.acoes,
      metaLikesAcoes: sala.metaLikesAcoes
    };
    fs.writeFileSync(arquivo, JSON.stringify(payload, null, 2), 'utf8');
    sala.ultimoSaveEm = salvoEm;
    return { ok: true, salvoEm };
  } catch (erro) {
    console.error(`[SAVE][${sala.id}] Erro ao salvar:`, erro.message);
    return { ok: false, erro: erro.message };
  }
}

function enviarParaSala(sala, objeto) {
  const texto = JSON.stringify(objeto);
  sala.clientes.forEach((cliente) => {
    if (cliente.readyState === WebSocket.OPEN) {
      try { cliente.send(texto); } catch (e) {}
    }
  });
}

function obterStatusTelasAcoes(sala) {
  const onlineSet = new Set();
  sala.clientes.forEach((c) => {
    if (c.readyState === WebSocket.OPEN && Number(c.telaAcoes) >= 1 && Number(c.telaAcoes) <= 10) {
      onlineSet.add(Number(c.telaAcoes));
    }
  });
  const telas = {};
  for (let i = 1; i <= 10; i++) telas[i] = onlineSet.has(i);
  return telas;
}

function enviarEstadoTelasAcoes(sala) {
  enviarParaSala(sala, { tipo: 'estado_telas_acoes', telas: obterStatusTelasAcoes(sala) });
}

function enviarListaAcoes(sala, clienteAlvo = null) {
  const payload = JSON.stringify({ tipo: 'lista_acoes', acoes: sala.acoes });
  if (clienteAlvo) {
    if (clienteAlvo.readyState === WebSocket.OPEN) {
      try { clienteAlvo.send(payload); } catch (e) {}
    }
    return;
  }
  sala.clientes.forEach((cliente) => {
    if (cliente.readyState === WebSocket.OPEN) {
      try { cliente.send(payload); } catch (e) {}
    }
  });
}

function agendarSaveSala(sala, delayMs = 400) {
  if (timersSaveSala.has(sala.id)) clearTimeout(timersSaveSala.get(sala.id));
  const timer = setTimeout(() => {
    timersSaveSala.delete(sala.id);
    const resultado = salvarEstadoSalaAgora(sala);
    enviarParaSala(sala, { tipo: 'save_status', salaId: sala.id, ...resultado });
  }, delayMs);
  timersSaveSala.set(sala.id, timer);
}

function ordenarTops(lista, campoValor) {
  return [...lista]
    .sort((a, b) => (Number(b[campoValor]) || 0) - (Number(a[campoValor]) || 0))
    .slice(0, 20);
}

function registrarTopCurtida(sala, usuario, avatar, delta) {
  const valor = Math.max(0, Number(delta) || 0);
  if (valor <= 0) return;
  const nome = String(usuario || 'Anônimo');
  const atual = sala.tops.curtidas.find((item) => item.usuario === nome);
  if (atual) {
    atual.total = (Number(atual.total) || 0) + valor;
    if (avatar) atual.avatar = avatar;
  } else {
    sala.tops.curtidas.push({ usuario: nome, avatar: avatar || '', total: valor });
  }
  sala.tops.curtidas = ordenarTops(sala.tops.curtidas, 'total');
}

function registrarTopPresente(sala, usuario, avatar, moedas, quantidade) {
  const valorMoedas = Math.max(0, Number(moedas) || 0);
  const qtd = Math.max(0, Number(quantidade) || 0);
  if (valorMoedas <= 0 && qtd <= 0) return;
  const nome = String(usuario || 'Anônimo');
  const atual = sala.tops.presentes.find((item) => item.usuario === nome);
  if (atual) {
    atual.moedas = (Number(atual.moedas) || 0) + valorMoedas;
    atual.quantidade = (Number(atual.quantidade) || 0) + qtd;
    if (avatar) atual.avatar = avatar;
  } else {
    sala.tops.presentes.push({
      usuario: nome,
      avatar: avatar || '',
      moedas: valorMoedas,
      quantidade: qtd
    });
  }
  sala.tops.presentes = ordenarTops(sala.tops.presentes, 'moedas');
}

function registrarTopCombo(sala, comboId, usuario, avatar, presente, icone, streak, moedas, finalizado) {
  const s = Math.max(0, Number(streak) || 0);
  if (s < 2) return;

  if (!Array.isArray(sala.tops.combos)) sala.tops.combos = [];
  const chave = String(comboId || `${usuario}:${presente}`).toLowerCase();
  const atual = sala.tops.combos.find((item) => String(item.comboId || '').toLowerCase() === chave);
  const agora = Date.now();

  if (atual) {
    atual.streak = Math.max(Number(atual.streak) || 0, s);
    atual.moedas = Math.max(Number(atual.moedas) || 0, Number(moedas) || 0);
    atual.finalizado = Boolean(atual.finalizado || finalizado);
    atual.atualizadoEm = agora;
    if (avatar) atual.avatar = avatar;
    if (icone) atual.icone = icone;
  } else {
    sala.tops.combos.push({
      comboId: chave,
      usuario: String(usuario || 'Anônimo'),
      avatar: avatar || '',
      presente: String(presente || 'Presente'),
      icone: icone || '',
      streak: s,
      moedas: Math.max(0, Number(moedas) || 0),
      finalizado: Boolean(finalizado),
      atualizadoEm: agora
    });
  }

  sala.tops.combos = [...sala.tops.combos]
    .sort((a, b) => (Number(b.streak) || 0) - (Number(a.streak) || 0) || (Number(b.atualizadoEm) || 0) - (Number(a.atualizadoEm) || 0))
    .slice(0, 15);
}

function registrarTopGift(sala, usuario, avatar, presente, icone, moedasUnit) {
  const valor = Math.max(0, Number(moedasUnit) || 0);
  if (valor <= 0) return;
  const atual = Number(sala.tops.maiorPresente?.moedas) || 0;
  if (valor > atual) {
    sala.tops.maiorPresente = {
      usuario: String(usuario || 'Anônimo'),
      avatar: avatar || '',
      presente: String(presente || 'Presente'),
      icone: icone || '',
      moedas: valor,
      atualizadoEm: Date.now()
    };
  }
}

function obterSala(salaId) {
  const id = String(salaId || 'padrao').trim() || 'padrao';
  if (!salas.has(id)) {
    const salvo = carregarEstadoPersistido(id);
    const statsBase = { ...criarStatsVazio(), ...(salvo?.statsLive || {}) };
    statsBase.recentes = Array.isArray(statsBase.recentes) ? statsBase.recentes.slice(0, 15) : [];

    salas.set(id, {
      id,
      clientes: new Set(),
      conexaoTikTok: null,
      usuarioAtual: '',
      statsLive: statsBase,
      chatHistorico: [],
      cronometro: {
        segundos: Math.max(0, numeroFinito(salvo?.cronometro?.segundos, TEMPO_PADRAO_SEGUNDOS)),
        travado: Boolean(salvo?.cronometro?.travado),
        modoInfinito: Boolean(salvo?.cronometro?.modoInfinito),
        pausado: Boolean(salvo?.cronometro?.pausado)
      },
      acumuladorDecimal: Math.max(0, numeroFinito(salvo?.acumuladorDecimal, 0)),
      regrasTempo: { ...criarRegrasTempoPadrao(), ...(salvo?.regrasTempo || {}) },
      timerResgate: null,
      resgateAtivo: false,
      estiloTimer: { ...criarEstiloPadrao(), ...(salvo?.estiloTimer || {}) },
      configTops: mesclarConfigTops(criarConfigTopsPadrao(), salvo?.configTops),
      tops: {
        curtidas: Array.isArray(salvo?.tops?.curtidas) ? salvo.tops.curtidas : [],
        presentes: Array.isArray(salvo?.tops?.presentes) ? salvo.tops.presentes : [],
        combos: Array.isArray(salvo?.tops?.combos) ? salvo.tops.combos : [],
        maiorPresente: salvo?.tops?.maiorPresente || null
      },
      acoes: Array.isArray(salvo?.acoes) ? salvo.acoes.map(normalizarAcao) : [],
      cooldownsAcoes: new Map(),
      metaLikesAcoes: Number(salvo?.metaLikesAcoes) || 0,
      ultimoSaveEm: salvo?.atualizadoEm || null,
      combosAtivos: new Map(),
      msgsVistas: new Map()
    });
  }
  return salas.get(id);
}

function dispararAcaoParaSala(sala, acao, contexto = {}, forcarTeste = false) {
  if (!acao || typeof acao !== 'object') return false;
  if (!forcarTeste && acao.ativa === false) return false;

  const agora = Date.now();
  const cdMs = Math.max(0, Number(acao.cooldownSeg) || 0) * 1000;
  if (!forcarTeste && cdMs > 0) {
    const ultimo = sala.cooldownsAcoes.get(acao.id) || 0;
    if (agora - ultimo < cdMs) return false;
  }

  sala.cooldownsAcoes.set(acao.id, agora);
  enviarParaSala(sala, {
    tipo: 'disparar_acao',
    acao: normalizarAcao(acao),
    contexto: {
      usuario: contexto.usuario || 'Alguém',
      presente: contexto.presente || '',
      qtd: contexto.qtd ?? contexto.quantidade ?? 1,
      moedas: contexto.moedas ?? 0,
      comentario: contexto.comentario || ''
    }
  });
  return true;
}

function acionarGatilhosAcoes(sala, tipoEvento, ctx = {}) {
  if (!Array.isArray(sala.acoes) || sala.acoes.length === 0) return;

  for (const acao of sala.acoes) {
    if (!acao.ativa) continue;
    if (acao.gatilhoTipo !== tipoEvento) continue;

    if (tipoEvento === 'gift') {
      if (acao.comboFinalOnly && !ctx.finalizado) continue;

      const bateuId = acao.giftId && String(ctx.giftId || '') === acao.giftId;
      const bateuNome = acao.giftNome && normalizarTextoGift(ctx.presente) === normalizarTextoGift(acao.giftNome);
      const bateuMoedas = acao.moedasMin > 0 && (Number(ctx.moedasUnit) || 0) >= acao.moedasMin;

      if (!bateuId && !bateuNome && !bateuMoedas) continue;
      dispararAcaoParaSala(sala, acao, ctx);
    } else if (tipoEvento === 'follow') {
      dispararAcaoParaSala(sala, acao, ctx);
    } else if (tipoEvento === 'like') {
      const meta = Math.max(1, Number(acao.metaLikes) || 100);
      const totalAcumulado = Number(sala.metaLikesAcoes) || 0;
      const anterior = totalAcumulado - (Number(ctx.deltaLikes) || 1);
      if (Math.floor(totalAcumulado / meta) > Math.floor(Math.max(0, anterior) / meta)) {
        dispararAcaoParaSala(sala, acao, { ...ctx, qtd: meta });
      }
    } else if (tipoEvento === 'chat') {
      const chave = normalizarTextoGift(acao.palavraChave);
      if (!chave) continue;
      const comentarioNorm = normalizarTextoGift(ctx.comentario);
      const bateu = acao.modoPalavra === 'exato'
        ? comentarioNorm === chave
        : comentarioNorm.includes(chave);
      if (bateu) dispararAcaoParaSala(sala, acao, ctx);
    }
  }
}

function limparCacheCombos(sala) {
  const agora = Date.now();
  for (const [chave, info] of sala.combosAtivos.entries()) {
    if (agora - info.ts > 20000) sala.combosAtivos.delete(chave);
  }
  for (const [id, ts] of sala.msgsVistas.entries()) {
    if (agora - ts > 15000) sala.msgsVistas.delete(id);
  }
}

function somarSegundosComFracao(sala, valor) {
  const num = Number(valor);
  if (!Number.isFinite(num) || num <= 0) return 0;

  const baseAcum = Math.max(0, numeroFinito(sala.acumuladorDecimal, 0));
  const totalAcum = Number((baseAcum + num).toFixed(6));
  const inteiros = Math.floor(totalAcum + 1e-9);
  if (inteiros > 0) {
    sala.acumuladorDecimal = Math.max(0, Number((totalAcum - inteiros).toFixed(6)));
    sala.cronometro.segundos = Math.max(0, numeroFinito(sala.cronometro.segundos, 0) + inteiros);
  } else {
    sala.acumuladorDecimal = totalAcum;
  }
  return inteiros;
}

function registrarRecente(sala, tipo, texto) {
  sala.statsLive.recentes.unshift({
    tipo: tipo || 'info',
    texto: String(texto || '')
  });
  if (sala.statsLive.recentes.length > 15) sala.statsLive.recentes.pop();
}

function registrarRecenteCombo(sala, chaveCombo, texto) {
  const existente = sala.statsLive.recentes.find((item) => item.comboKey === chaveCombo);
  if (existente) {
    existente.texto = String(texto || '');
    const idx = sala.statsLive.recentes.indexOf(existente);
    if (idx > 0) {
      sala.statsLive.recentes.splice(idx, 1);
      sala.statsLive.recentes.unshift(existente);
    }
    return;
  }

  sala.statsLive.recentes.unshift({
    tipo: 'presente',
    texto: String(texto || ''),
    comboKey: chaveCombo
  });
  if (sala.statsLive.recentes.length > 15) sala.statsLive.recentes.pop();
}

function registrarChat(sala, msg) {
  sala.chatHistorico.push(msg);
  if (sala.chatHistorico.length > 30) sala.chatHistorico.shift();
}

function enviarStats(sala) {
  enviarParaSala(sala, { tipo: 'stats_live', stats: sala.statsLive });
}

function enviarTops(sala) {
  enviarParaSala(sala, { tipo: 'estado_tops', tops: sala.tops });
}

function enviarConfigTops(sala) {
  enviarParaSala(sala, { tipo: 'config_tops', config: sala.configTops });
}

function enviarEstiloTimer(sala) {
  enviarParaSala(sala, { tipo: 'estilo_timer', estilo: sala.estiloTimer });
}

function enviarRegrasTempo(sala) {
  enviarParaSala(sala, { tipo: 'regras_tempo', regras: sala.regrasTempo });
}

function enviarEstadoCronometro(sala) {
  enviarParaSala(sala, { tipo: 'estado_cronometro', cronometro: montarPayloadCronometro(sala) });
}

function pararResgateInfinito(sala) {
  if (sala.timerResgate) {
    clearTimeout(sala.timerResgate);
    sala.timerResgate = null;
  }
  if (sala.resgateAtivo) {
    sala.resgateAtivo = false;
    enviarParaSala(sala, { tipo: 'parar_resgate_infinito' });
  }
}

function iniciarResgateInfinito(sala, tempoAtual = 1) {
  if (!sala.cronometro.modoInfinito || sala.resgateAtivo) return;
  sala.resgateAtivo = true;

  const baseAtual = Math.max(1, Number(tempoAtual) || 1);
  const alvo = sortearEntre(Math.min(50, Math.max(15, baseAtual + 6)), 50);
  let passos = 0;
  const maxPassos = 40;

  function proximoPasso() {
    if (
      !sala.cronometro.modoInfinito ||
      !sala.resgateAtivo ||
      sala.cronometro.segundos >= alvo ||
      passos >= maxPassos
    ) {
      pararResgateInfinito(sala);
      enviarEstadoCronometro(sala);
      agendarSaveSala(sala);
      return;
    }

    passos += 1;
    const restante = alvo - sala.cronometro.segundos;
    const opcoesSalto = [1, 1, 2, 2, 3, 3, 4];
    let salto = opcoesSalto[Math.floor(Math.random() * opcoesSalto.length)];
    if (salto > restante) salto = restante;

    sala.cronometro.segundos += salto;
    enviarEstadoCronometro(sala);

    const nomeSimulado = NOMES_SIMULADOS[Math.floor(Math.random() * NOMES_SIMULADOS.length)];
    enviarParaSala(sala, {
      tipo: 'seguidor',
      usuario: nomeSimulado,
      avatar: '',
      segundos: salto,
      simulado: true,
      prioridadeReal: false,
      cronometroTravado: false
    });

    sala.timerResgate = setTimeout(proximoPasso, sortearEntre(650, 1300));
  }

  proximoPasso();
}

function obterNomeUsuario(data, padrao = 'Anônimo') {
  return (
    data.user?.uniqueId ||
    data.user?.displayId ||
    data.user?.nickname ||
    data.uniqueId ||
    data.nickname ||
    padrao
  );
}

function obterAvatarUsuario(data) {
  const user = data?.user || {};
  return (
    user.profilePicture?.url?.[0] ||
    user.profilePicture?.urls?.[0] ||
    user.profilePicture?.urlList?.[0] ||
    user.avatarThumb?.url?.[0] ||
    user.avatarThumb?.urlList?.[0] ||
    user.avatarMedium?.url?.[0] ||
    user.avatarMedium?.urlList?.[0] ||
    data?.profilePictureUrl ||
    data?.avatarThumb?.url?.[0] ||
    ''
  );
}

function normalizarTextoGift(valor) {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extrairDiamantesEvento(data) {
  const candidatos = [
    data?.diamondCount,
    data?.diamond_count,
    data?.gift?.diamondCount,
    data?.gift?.diamond_count,
    data?.extendedGiftInfo?.diamondCount,
    data?.extendedGiftInfo?.diamond_count,
    data?.coins
  ];
  for (const val of candidatos) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return 0;
}

function buscarGiftLocal(nomeOuId) {
  if (!giftsCache || typeof giftsCache !== 'object') return null;

  const idStr = String(nomeOuId?.id ?? '').trim();
  if (idStr && giftsCache[idStr] && typeof giftsCache[idStr] === 'object') {
    return giftsCache[idStr];
  }

  const lista = Array.isArray(giftsCache) ? giftsCache : Object.values(giftsCache);
  const idNum = Number(nomeOuId?.id);
  if (Number.isFinite(idNum) && idNum > 0) {
    const porId = lista.find(
      (g) => g && (Number(g.id) === idNum || Number(g.giftId) === idNum || Number(g.gift_id) === idNum)
    );
    if (porId) return porId;
  }

  const nomeNorm = normalizarTextoGift(nomeOuId?.nome);
  if (nomeNorm) {
    const porNome = lista.find((g) => g && normalizarTextoGift(g.nome) === nomeNorm);
    if (porNome) return porNome;
  }

  return null;
}

function aplicarComandoCronometro(sala, dados) {
  const acao = String(dados?.acao || '').trim();

  if (acao === 'pausar') {
    pararResgateInfinito(sala);
    sala.cronometro.pausado = true;
    enviarEstadoCronometro(sala);
    enviarParaSala(sala, { tipo: 'comando_cronometro', acao: 'pausar' });
  } else if (acao === 'continuar') {
    sala.cronometro.pausado = false;
    enviarEstadoCronometro(sala);
    enviarParaSala(sala, { tipo: 'comando_cronometro', acao: 'continuar' });
  } else if (acao === 'zerar') {
    pararResgateInfinito(sala);
    sala.cronometro.segundos = 0;
    sala.cronometro.travado = !sala.cronometro.modoInfinito;
    sala.acumuladorDecimal = 0;
    enviarEstadoCronometro(sala);
    enviarParaSala(sala, { tipo: 'comando_cronometro', acao: 'zerar', segundos: 0 });
  } else if (acao === 'redefinir') {
    pararResgateInfinito(sala);
    const bruto = Number(dados.segundos);
    const novo = Number.isFinite(bruto) && bruto >= 0 ? Math.round(bruto) : TEMPO_PADRAO_SEGUNDOS;
    sala.cronometro.segundos = novo;
    sala.cronometro.travado = novo === 0 && !sala.cronometro.modoInfinito;
    sala.cronometro.pausado = false;
    sala.acumuladorDecimal = 0;
    enviarEstadoCronometro(sala);
    enviarParaSala(sala, { tipo: 'comando_cronometro', acao: 'redefinir', segundos: novo });
  } else if (acao === 'ajustar') {
    pararResgateInfinito(sala);
    const delta = Math.round(numeroFinito(dados.delta, 0));
    const atual = Math.max(0, numeroFinito(sala.cronometro.segundos, 0));
    const proximo = Math.max(0, atual + delta);
    sala.cronometro.segundos = proximo;
    if (proximo > 0) {
      sala.cronometro.travado = false;
    } else if (!sala.cronometro.modoInfinito) {
      sala.cronometro.travado = true;
      sala.acumuladorDecimal = 0;
    }
    enviarEstadoCronometro(sala);
    enviarParaSala(sala, { tipo: 'comando_cronometro', acao: 'ajustar', delta, segundos: proximo });
  }

  agendarSaveSala(sala);
}

function processarEventoGift(sala, data) {
  limparCacheCombos(sala);

  const msgId = data.msgId || data.common?.msgId || '';
  if (msgId) {
    const chaveMsg = String(msgId);
    if (sala.msgsVistas.has(chaveMsg)) return;
    sala.msgsVistas.set(chaveMsg, Date.now());
  } else {
    // Fallback de deduplicação para eventos sem msgId (ex.: presentes de 1 moeda
    // que o TikTok reenvia com id diferente): chave por sala+usuário+presente+quantidade
    // dentro de janela curta, evitando soma dupla no cronômetro/fila.
    const chaveFallback = `${sala.id}|${usuario}|${giftId}|${repeatCount}`;
    const tsAnterior = sala.msgsVistas.get(chaveFallback);
    if (tsAnterior && (Date.now() - tsAnterior) < 800) return;
    sala.msgsVistas.set(chaveFallback, Date.now());
  }

  const usuario = obterNomeUsuario(data, 'Alguém');
  const avatar = obterAvatarUsuario(data);
  const nomePresente =
    data.giftName ||
    data.gift?.name ||
    data.extendedGiftInfo?.name ||
    `Presente #${data.giftId || data.gift?.id || 'desconhecido'}`;
  const giftId =
    data.giftId ||
    data.gift?.id ||
    data.gift?.gift_id ||
    data.extendedGiftInfo?.id ||
    nomePresente;

  const repeatCount = Math.max(1, Number(data.repeatCount ?? data.repeat_count) || 1);
  const diamantesUnidade = extrairDiamantesEvento(data);
  const groupId = data.groupId || data.common?.groupId || '';
  const ehRepeatEnd = Boolean(data.repeatEnd ?? data.repeat_end) || data.repeatEnd === 1;

  let quantidade = repeatCount;
  const temControleCombo =
    Boolean(groupId) || repeatCount > 1 || data.repeatEnd !== undefined || data.repeat_end !== undefined;
  const chaveComboLog = temControleCombo
    ? `${usuario}:${giftId}:${groupId || 'sem-grupo'}`
    : '';

  if (temControleCombo) {
    const anterior = sala.combosAtivos.get(chaveComboLog);
    const agora = Date.now();
    const mesmoCombo = anterior && (
      !anterior.finalizado || (agora - anterior.ts < 4000 && repeatCount <= anterior.count)
    );
    const jaContado = mesmoCombo ? anterior.count : 0;
    quantidade = Math.max(0, repeatCount - jaContado);

    sala.combosAtivos.set(chaveComboLog, {
      count: Math.max(jaContado, repeatCount),
      finalizado: ehRepeatEnd,
      ts: agora
    });

    if (quantidade <= 0) return;
  }

  const local = buscarGiftLocal({ id: giftId, nome: nomePresente });
  const nomeExibicao = local?.nome || nomePresente;
  const iconeLocal = local && local.icone ? normalizarIconeLocal(local.icone) : '';
  const icone = iconeLocal || avatar;

  const multMoeda = Math.max(0, numeroFinito(sala.regrasTempo.segundosPorMoeda, 1));
  const baseMoedasLocal = local ? Number(local.moedas ?? local.coins ?? local.segundos) : NaN;
  const moedasLiveValida = diamantesUnidade > 0 ? diamantesUnidade : NaN;

  let baseMoedas = 1;
  if (Number.isFinite(moedasLiveValida) && Number.isFinite(baseMoedasLocal) && baseMoedasLocal > 0) {
    baseMoedas = Math.max(moedasLiveValida, baseMoedasLocal);
  } else if (Number.isFinite(moedasLiveValida)) {
    baseMoedas = moedasLiveValida;
  } else if (Number.isFinite(baseMoedasLocal) && baseMoedasLocal > 0) {
    baseMoedas = baseMoedasLocal;
  }

  const diamantesTotal = baseMoedas * quantidade;
  const estaTravado = sala.cronometro.travado && !sala.cronometro.modoInfinito;
  const segundosCalculados = Number((baseMoedas * multMoeda * quantidade).toFixed(2));
  const segundosAdicionados = estaTravado ? 0 : segundosCalculados;

  if (sala.resgateAtivo) pararResgateInfinito(sala);

  if (!estaTravado && segundosAdicionados > 0) {
    somarSegundosComFracao(sala, segundosAdicionados);
    enviarEstadoCronometro(sala);
  }

  sala.statsLive.presentes += quantidade;
  sala.statsLive.diamantes += diamantesTotal;
  registrarTopPresente(sala, usuario, avatar, diamantesTotal, quantidade);
  registrarTopGift(sala, usuario, avatar, nomeExibicao, iconeLocal || '', baseMoedas);

  const comboTotal = temControleCombo ? repeatCount : quantidade;
  // registrarTopCombo apenas para combos reais (>=2); evita criar
  // entrada de combo fantasma quando repeatCount=1 (1 moeda)
  if (temControleCombo && comboTotal >= 2) {
    const chaveCombo = chaveComboLog || `${usuario}:${giftId}:combo`;
    registrarTopCombo(
      sala, chaveCombo, usuario, avatar, nomeExibicao, iconeLocal || '',
      comboTotal, baseMoedas * comboTotal, ehRepeatEnd
    );
  }

  if (chaveComboLog) {
    const segsTotalCombo = Number((baseMoedas * multMoeda * repeatCount).toFixed(2));
    registrarRecenteCombo(sala, chaveComboLog, `${usuario} → ${repeatCount}x ${nomeExibicao} (+${segsTotalCombo}s)`);
  } else {
    registrarRecente(sala, 'presente', `${usuario} → ${quantidade}x ${nomeExibicao} (+${segundosAdicionados}s)`);
  }

  enviarStats(sala);
  enviarTops(sala);
  agendarSaveSala(sala);

  enviarParaSala(sala, {
    tipo: 'presente',
    usuario,
    avatar,
    icone,
    presente: nomeExibicao,
    quantidade,
    combo: comboTotal,
    moedas: diamantesTotal,
    moedasUnit: baseMoedas,
    segundos: segundosAdicionados,
    semIconeBase: !iconeLocal,
    prioridadeReal: true,
    cronometroTravado: estaTravado
  });

  acionarGatilhosAcoes(sala, 'gift', {
    usuario,
    giftId,
    presente: nomeExibicao,
    qtd: comboTotal,
    moedas: diamantesTotal,
    moedasUnit: baseMoedas,
    finalizado: temControleCombo ? ehRepeatEnd : true
  });
}

async function desconectarLive(sala) {
  if (sala.conexaoTikTok) {
    try { await sala.conexaoTikTok.disconnect(); } catch (e) {}
    sala.conexaoTikTok = null;
  }
  cancelarBroadcastLikes(sala.id);
  sala.usuarioAtual = '';
  enviarParaSala(sala, { tipo: 'status_live', conectado: false, mensagem: 'Desconectado da live' });
}

async function conectarLive(sala, usuarioInput) {
  const username = String(usuarioInput || '').replace('@', '').trim();
  if (!username) {
    enviarParaSala(sala, { tipo: 'status_live', conectado: false, mensagem: 'Digite um @usuario válido' });
    return;
  }

  await desconectarLive(sala);
  giftsCache = carregarGifts();
  sala.statsLive = criarStatsVazio();
  sala.tops = { curtidas: [], presentes: [], combos: [], maiorPresente: null };
  sala.chatHistorico = [];
  sala.combosAtivos.clear();
  sala.msgsVistas.clear();
  sala.metaLikesAcoes = 0;
  enviarStats(sala);
  enviarTops(sala);
  enviarParaSala(sala, { tipo: 'chat_historico', mensagens: [] });
  agendarSaveSala(sala, 100);

  enviarParaSala(sala, {
    tipo: 'status_live',
    conectando: true,
    conectado: false,
    mensagem: `Conectando em @${username}...`
  });

  try {
    const { TikTokLiveConnection, WebcastEvent, RoomIdRouteConfig } = await import('tiktok-live-connector');
    if (RoomIdRouteConfig) {
      RoomIdRouteConfig.skipFetchRoomIdFromEulerRoute = false;
    }

    const conn = new TikTokLiveConnection(username, {
      enableExtendedGiftInfo: true,
      signApiKey: process.env.EULERSTREAM_API_KEY || undefined
    });

    conn.on(WebcastEvent.ROOM_USER, (data) => {
      const qtd = data.viewerCount ?? data.total ?? null;
      if (qtd !== null && !Number.isNaN(Number(qtd))) {
        sala.statsLive.espectadores = Number(qtd);
        enviarStats(sala);
      }
    });

    conn.on(WebcastEvent.MEMBER, (data) => {
      const usuario = obterNomeUsuario(data, 'Espectador');
      registrarRecente(sala, 'entrou', `${usuario} entrou na live`);
      enviarStats(sala);
    });

    conn.on(WebcastEvent.LIKE, (data) => {
      const usuario = obterNomeUsuario(data, 'Espectador');
      const avatar = obterAvatarUsuario(data);
      const deltaLikes = Math.max(1, Number(data.likeCount ?? data.count ?? data.likes ?? 1) || 1);
      const total = Number(data.totalLikeCount ?? data.total ?? 0);

      if (total > 0) sala.statsLive.likes = total;
      else sala.statsLive.likes += deltaLikes;

      sala.metaLikesAcoes = (Number(sala.metaLikesAcoes) || 0) + deltaLikes;
      registrarTopCurtida(sala, usuario, avatar, deltaLikes);
      acionarGatilhosAcoes(sala, 'like', { usuario, deltaLikes, qtd: sala.metaLikesAcoes });
      agendarBroadcastLikes(sala, 150);
      agendarSaveSala(sala, 2000);
    });

    conn.on(WebcastEvent.CHAT, (data) => {
      const usuario = obterNomeUsuario(data, 'Anônimo');
      const comentario = String(data.content ?? data.comment ?? '').trim();
      if (!comentario) return;

      const msg = { usuario, comentario };
      registrarChat(sala, msg);
      enviarParaSala(sala, { tipo: 'chat', usuario, comentario });
      acionarGatilhosAcoes(sala, 'chat', { usuario, comentario });
    });

    conn.on(WebcastEvent.FOLLOW, (data) => {
      const usuario = obterNomeUsuario(data, 'Seguidor');
      const avatar = obterAvatarUsuario(data);

      if (sala.resgateAtivo) pararResgateInfinito(sala);

      sala.statsLive.seguidores += 1;
      registrarRecente(sala, 'seguidor', `+Seguidor: ${usuario}`);
      enviarStats(sala);

      const estaTravado = sala.cronometro.travado && !sala.cronometro.modoInfinito;
      const segsSeguidor = estaTravado ? 0 : Math.max(0, numeroFinito(sala.regrasTempo.segundosPorSeguidor, 1));
      if (!estaTravado && segsSeguidor > 0) {
        somarSegundosComFracao(sala, segsSeguidor);
        enviarEstadoCronometro(sala);
      }

      agendarSaveSala(sala);

      enviarParaSala(sala, {
        tipo: 'seguidor',
        usuario,
        avatar,
        segundos: segsSeguidor,
        prioridadeReal: true,
        cronometroTravado: estaTravado
      });

      acionarGatilhosAcoes(sala, 'follow', { usuario, qtd: 1 });
    });

    conn.on(WebcastEvent.GIFT, (data) => {
      processarEventoGift(sala, data);
    });

    conn.on('disconnected', () => {
      cancelarBroadcastLikes(sala.id);
      salvarEstadoSalaAgora(sala);
      if (sala.conexaoTikTok === conn) {
        sala.conexaoTikTok = null;
        sala.usuarioAtual = '';
        enviarParaSala(sala, {
          tipo: 'status_live',
          conectado: false,
          mensagem: 'Live desconectada'
        });
      }
    });

    const estado = await conn.connect();
    sala.conexaoTikTok = conn;
    sala.usuarioAtual = username;

    console.log(`[LIVE][${sala.id}] Conectado em @${username} (sala ${estado.roomId})`);
    enviarParaSala(sala, {
      tipo: 'status_live',
      conectado: true,
      usuario: username,
      mensagem: `Ao vivo em @${username}`
    });
  } catch (erro) {
    console.error(`[LIVE][${sala.id}] Erro ao conectar:`, erro.message);
    sala.conexaoTikTok = null;
    enviarParaSala(sala, {
      tipo: 'status_live',
      conectado: false,
      mensagem: `Erro: ${erro.message || 'Usuário pode não estar ao vivo'}`
    });
  }
}

function responderJson(res, status, dados) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify(dados));
}

function servirArquivoHtml(res, caminho) {
  fs.readFile(caminho, 'utf8', (erro, conteudo) => {
    if (erro) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Arquivo não encontrado.');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(conteudo);
  });
}

function lerCorpoJson(req, limiteBytes = 1e6) {
  return new Promise((resolve, reject) => {
    let corpo = '';
    let encerrado = false;

    req.on('data', (chunk) => {
      if (encerrado) return;
      corpo += chunk.toString();
      if (Buffer.byteLength(corpo, 'utf8') > limiteBytes) {
        encerrado = true;
        reject(new Error('Corpo da requisição muito grande.'));
        req.destroy();
      }
    });

    req.on('end', () => {
      if (encerrado) return;
      encerrado = true;
      try { resolve(corpo ? JSON.parse(corpo) : {}); }
      catch { reject(new Error('JSON inválido')); }
    });

    req.on('error', (erro) => {
      if (encerrado) return;
      encerrado = true;
      reject(erro);
    });
  });
}

const EXTENSOES_UPLOAD_ACAO = {
  '.png': 'imagem',
  '.jpg': 'imagem',
  '.jpeg': 'imagem',
  '.webp': 'imagem',
  '.gif': 'gif',
  '.mp4': 'video',
  '.webm': 'video',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio'
};

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('URL inválida.');
    return;
  }

  const rota = url.pathname;

  if (req.method === 'GET' && rota === '/health') {
    return responderJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
  }

  if (req.method === 'GET' && rota === '/api/estado') {
    const salaId = url.searchParams.get('sala') || 'seila-admin';
    const sala = obterSala(salaId);
    return responderJson(res, 200, {
      ok: true,
      salaId: sala.id,
      ultimoSaveEm: sala.ultimoSaveEm,
      cronometro: montarPayloadCronometro(sala),
      regrasTempo: sala.regrasTempo,
      estiloTimer: sala.estiloTimer,
      configTops: sala.configTops,
      statsLive: sala.statsLive,
      tops: sala.tops,
      acoes: sala.acoes,
      telasAcoes: obterStatusTelasAcoes(sala)
    });
  }

  if (req.method === 'POST' && rota === '/api/upload-acao') {
    try {
      const body = await lerCorpoJson(req, 35 * 1024 * 1024);
      const nomeOriginal = String(body.nome || 'arquivo').replace(/[^a-zA-Z0-9._-]/g, '_');
      const extUpload = path.extname(nomeOriginal).toLowerCase();
      if (!EXTENSOES_UPLOAD_ACAO[extUpload]) {
        return responderJson(res, 400, { ok: false, erro: 'Formato não suportado.' });
      }

      let base64 = String(body.base64 || '');
      const idxVirgula = base64.indexOf(',');
      if (idxVirgula >= 0) base64 = base64.slice(idxVirgula + 1);
      if (!base64) return responderJson(res, 400, { ok: false, erro: 'Arquivo vazio.' });

      const buffer = Buffer.from(base64, 'base64');
      if (!buffer.length || buffer.length > 30 * 1024 * 1024) {
        return responderJson(res, 400, { ok: false, erro: 'Arquivo excede 30 MB.' });
      }

      fs.mkdirSync(pastaAssetsAcoes, { recursive: true });
      const baseLimpo = path.basename(nomeOriginal, extUpload).slice(0, 40) || 'midia';
      const nomeFinal = `${Date.now()}-${gerarIdCurto()}-${baseLimpo}${extUpload}`;
      fs.writeFileSync(path.join(pastaAssetsAcoes, nomeFinal), buffer);

      return responderJson(res, 200, {
        ok: true,
        url: `/assets/acoes/${nomeFinal}`,
        categoria: EXTENSOES_UPLOAD_ACAO[extUpload]
      });
    } catch (erro) {
      return responderJson(res, 400, { ok: false, erro: erro.message || 'Falha no upload.' });
    }
  }

  if (req.method === 'GET' && (rota === '/' || rota === '/login')) return servirArquivoHtml(res, caminhoLogin);
  if (req.method === 'GET' && (rota === '/painel' || rota === '/panel/painel.html')) return servirArquivoHtml(res, caminhoPainel);
  if (req.method === 'GET' && (rota === '/overlay' || rota === '/overlays/overlay-teste.html')) return servirArquivoHtml(res, caminhoOverlay);
  if (req.method === 'GET' && (rota === '/overlay-top-likes' || rota === '/overlays/top-likes.html')) return servirArquivoHtml(res, caminhoTopLikes);
  if (req.method === 'GET' && (rota === '/overlay-top-coins' || rota === '/overlays/top-coins.html')) return servirArquivoHtml(res, caminhoTopCoins);
  if (req.method === 'GET' && (rota === '/overlay-top-combo' || rota === '/overlays/top-combo.html')) return servirArquivoHtml(res, caminhoTopCombo);
  if (req.method === 'GET' && (rota === '/overlay-top-gift' || rota === '/overlays/top-gift.html')) return servirArquivoHtml(res, caminhoTopGift);
  if (req.method === 'GET' && (rota === '/overlay-acoes' || rota === '/overlays/acoes.html')) return servirArquivoHtml(res, caminhoOverlayAcoes);

  if (req.method === 'GET' && rota === '/api/atalho') {
    const salaId = url.searchParams.get('sala') || 'seila-admin';
    const acao = String(url.searchParams.get('acao') || '').toLowerCase().trim();
    const sala = obterSala(salaId);

    if (acao === 'pausar') aplicarComandoCronometro(sala, { acao: 'pausar' });
    else if (acao === 'continuar') aplicarComandoCronometro(sala, { acao: 'continuar' });
    else if (acao === 'toggle_pausa') aplicarComandoCronometro(sala, { acao: sala.cronometro.pausado ? 'continuar' : 'pausar' });
    else if (acao === 'zerar') aplicarComandoCronometro(sala, { acao: 'zerar' });
    else if (acao === 'mais30') aplicarComandoCronometro(sala, { acao: 'ajustar', delta: 30 });
    else if (acao === 'menos30') aplicarComandoCronometro(sala, { acao: 'ajustar', delta: -30 });
    else if (acao === 'redefinir1') aplicarComandoCronometro(sala, { acao: 'redefinir', segundos: 60 });
    else return responderJson(res, 400, { ok: false, erro: 'Ação inválida.' });

    return responderJson(res, 200, { ok: true, acao, segundos: sala.cronometro.segundos, pausado: sala.cronometro.pausado });
  }

  if (req.method === 'POST' && rota === '/api/register') {
    try {
      const body = await lerCorpoJson(req);
      const nome = String(body.nome || '').trim();
      const tiktok = String(body.tiktok || '').replace(/^@/, '').trim().toLowerCase();
      const email = String(body.email || '').trim().toLowerCase();
      const senha = String(body.senha || '');

      if (!nome || !tiktok || !email || senha.length < 6) {
        return responderJson(res, 400, { erro: 'Preencha todos os campos (senha mínima de 6 caracteres).' });
      }

      const usuarios = carregarUsuarios();
      if (usuarios.some((u) => u.email === email)) {
        return responderJson(res, 409, { erro: 'Este e-mail já está cadastrado.' });
      }

      const novoUsuario = {
        id: gerarIdCurto(),
        nome,
        tiktok,
        email,
        salaId: `sala-${gerarIdCurto()}`,
        isAdmin: false,
        senhaHash: gerarHashSenha(senha),
        criadoEm: new Date().toISOString()
      };

      usuarios.push(novoUsuario);
      salvarUsuarios(usuarios);

      const token = crypto.randomBytes(24).toString('hex');
      sessoes.set(token, novoUsuario.id);
      return responderJson(res, 201, { token, usuario: usuarioPublico(novoUsuario) });
    } catch (erro) {
      return responderJson(res, 400, { erro: erro.message || 'Erro ao cadastrar.' });
    }
  }

  if (req.method === 'POST' && rota === '/api/login') {
    try {
      const body = await lerCorpoJson(req);
      const identificador = String(body.identificador || '').trim().toLowerCase();
      const identificadorSemArroba = identificador.replace(/^@/, '');
      const senha = String(body.senha || '');

      if (!identificador || !senha) {
        return responderJson(res, 400, { erro: 'Informe usuário/e-mail e senha.' });
      }

      const usuarios = carregarUsuarios();
      const encontrado = usuarios.find(
        (u) => u.email === identificador || u.tiktok === identificadorSemArroba
      );

      if (!encontrado || !verificarSenha(senha, encontrado.senhaHash)) {
        return responderJson(res, 401, { erro: 'Usuário ou senha inválidos.' });
      }

      const token = crypto.randomBytes(24).toString('hex');
      sessoes.set(token, encontrado.id);
      return responderJson(res, 200, { token, usuario: usuarioPublico(encontrado) });
    } catch (erro) {
      return responderJson(res, 400, { erro: erro.message || 'Erro ao entrar.' });
    }
  }

  if (req.method === 'GET' && rota === '/api/me') {
    const auth = String(req.headers.authorization || '');
    const token = auth.replace('Bearer ', '').trim();
    const userId = sessoes.get(token);
    if (!userId) return responderJson(res, 401, { erro: 'Não autenticado.' });

    const usuario = carregarUsuarios().find((u) => u.id === userId);
    if (!usuario) return responderJson(res, 401, { erro: 'Conta não encontrada.' });
    return responderJson(res, 200, { usuario: usuarioPublico(usuario) });
  }

  const ext = path.extname(rota).toLowerCase();
  const tiposMime = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.json': 'application/json; charset=utf-8',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm'
  };

  if (req.method === 'GET' && tiposMime[ext]) {
    let caminhoDecodificado;
    try { caminhoDecodificado = decodeURIComponent(rota); }
    catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('URL inválida.');
      return;
    }

    const caminhoLimpo = caminhoDecodificado.replace(/^\/+/, '');
    const segmentos = caminhoLimpo.split(/[\\/]+/);
    const nomeBase = path.basename(caminhoLimpo).toLowerCase();

    if (segmentos.some((s) => s.startsWith('.')) || (ext === '.json' && nomeBase !== 'gifts.json')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Acesso negado.');
      return;
    }

    const candidatos = [
      path.join(pastaRaiz, caminhoLimpo),
      path.join(pastaRaiz, 'app', caminhoLimpo),
      path.join(__dirname, '..', caminhoLimpo),
      path.join(__dirname, '..', 'storage', caminhoLimpo)
    ];

    if (pastaStorageExterna) {
      candidatos.push(path.join(pastaStorageExterna, caminhoLimpo));
      if (caminhoLimpo.startsWith('storage/')) {
        candidatos.push(path.join(pastaStorageExterna, caminhoLimpo.slice('storage/'.length)));
      }
    }

    const basesPermitidas = [path.resolve(pastaRaiz)];
    if (pastaStorageExterna) basesPermitidas.push(path.resolve(pastaStorageExterna));

    const arquivoEncontrado = candidatos.find((p) => {
      try {
        const resolvido = path.resolve(p);
        const dentroDaBase = basesPermitidas.some(
          (base) => resolvido === base || resolvido.startsWith(base + path.sep)
        );
        if (!dentroDaBase) return false;
        if (ext === '.json' && path.basename(resolvido).toLowerCase() !== 'gifts.json') return false;
        return fs.existsSync(resolvido) && fs.statSync(resolvido).isFile();
      } catch {
        return false;
      }
    });

    if (arquivoEncontrado) {
      res.writeHead(200, { 'Content-Type': tiposMime[ext] });
      fs.createReadStream(arquivoEncontrado).pipe(res);
      return;
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Rota não encontrada.');
});

const wss = new WebSocket.Server({ server });

wss.on('connection', (ws, req) => {
  let salaId = 'seila-admin';
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    salaId = url.searchParams.get('sala') || 'seila-admin';
  } catch {}
  const sala = obterSala(salaId);

  ws.isOverlay = false;
  ws.telaAcoes = 0;
  sala.clientes.add(ws);

  giftsCache = carregarGifts();
  const presentesNormalizados = Object.fromEntries(
    Object.entries(giftsCache).map(([k, v]) => [k, normalizarPresenteParaPainel(v)])
  );
  ws.send(JSON.stringify({ tipo: 'lista_presentes', presentes: presentesNormalizados }));
  ws.send(JSON.stringify({
    tipo: 'status_live',
    conectado: Boolean(sala.conexaoTikTok),
    usuario: sala.usuarioAtual,
    mensagem: sala.conexaoTikTok ? `Ao vivo em @${sala.usuarioAtual}` : 'Desconectado da live'
  }));
  ws.send(JSON.stringify({ tipo: 'stats_live', stats: sala.statsLive }));
  ws.send(JSON.stringify({ tipo: 'estado_tops', tops: sala.tops }));
  ws.send(JSON.stringify({ tipo: 'config_tops', config: sala.configTops }));
  ws.send(JSON.stringify({ tipo: 'lista_acoes', acoes: sala.acoes }));
  ws.send(JSON.stringify({ tipo: 'estado_telas_acoes', telas: obterStatusTelasAcoes(sala) }));
  ws.send(JSON.stringify({
    tipo: 'save_status',
    salaId: sala.id,
    ok: Boolean(sala.ultimoSaveEm),
    salvoEm: sala.ultimoSaveEm || null
  }));
  ws.send(JSON.stringify({ tipo: 'chat_historico', mensagens: sala.chatHistorico }));
  ws.send(JSON.stringify({ tipo: 'estilo_timer', estilo: sala.estiloTimer }));
  ws.send(JSON.stringify({ tipo: 'regras_tempo', regras: sala.regrasTempo }));
  ws.send(JSON.stringify({ tipo: 'estado_cronometro', cronometro: montarPayloadCronometro(sala) }));

  const temOverlayAtivoInicial = Array.from(sala.clientes).some(
    (c) => c.readyState === WebSocket.OPEN && c.isOverlay
  );
  ws.send(JSON.stringify({ tipo: 'estado_overlay_ativo', ativo: temOverlayAtivoInicial }));

  ws.on('message', (mensagem) => {
    try {
      const dados = JSON.parse(mensagem.toString());
      if (!dados || typeof dados !== 'object') return;

      if (dados.tipo === 'ping') {
        if (ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify({ tipo: 'pong' })); } catch (e) {}
        }
        return;
      }

      if (dados.tipo === 'tela_acoes_status') {
        const numTela = Number(dados.tela);
        ws.telaAcoes = dados.online && numTela >= 1 && numTela <= 10 ? numTela : 0;
        enviarEstadoTelasAcoes(sala);
        return;
      }

      if (dados.tipo === 'salvar_acao' && dados.acao) {
        const nova = normalizarAcao(dados.acao);
        const idx = sala.acoes.findIndex((a) => a.id === nova.id);
        if (idx >= 0) sala.acoes[idx] = nova;
        else sala.acoes.unshift(nova);
        enviarListaAcoes(sala);
        agendarSaveSala(sala, 250);
        return;
      }

      if (dados.tipo === 'excluir_acao' && dados.id) {
        const alvo = String(dados.id);
        sala.acoes = sala.acoes.filter((a) => a.id !== alvo);
        sala.cooldownsAcoes.delete(alvo);
        enviarListaAcoes(sala);
        agendarSaveSala(sala, 250);
        return;
      }

      if (dados.tipo === 'toggle_acao' && dados.id) {
        const alvo = String(dados.id);
        const encontrada = sala.acoes.find((a) => a.id === alvo);
        if (encontrada) {
          encontrada.ativa = dados.ativa !== undefined ? Boolean(dados.ativa) : !encontrada.ativa;
          enviarListaAcoes(sala);
          agendarSaveSala(sala, 250);
        }
        return;
      }

      if (dados.tipo === 'testar_acao' && dados.id) {
        const encontrada = sala.acoes.find((a) => a.id === String(dados.id));
        if (encontrada) {
          dispararAcaoParaSala(sala, encontrada, {
            usuario: dados.usuario || 'Teste',
            presente: encontrada.giftNome || 'Presente Teste',
            qtd: 1,
            moedas: encontrada.moedasMin || 10,
            comentario: encontrada.palavraChave || 'teste'
          }, true);
        }
        return;
      }

      if (dados.tipo === 'disparar_acao') {
        const atalhoNorm = String(dados.atalhoTeclado || '').trim().toUpperCase().replace(/\s+/g, '');
        const encontrada = dados.id
          ? sala.acoes.find((a) => a.id === String(dados.id))
          : atalhoNorm
            ? sala.acoes.find((a) => a.ativa && String(a.atalhoTeclado || '').trim().toUpperCase().replace(/\s+/g, '') === atalhoNorm)
            : null;
        if (encontrada) {
          dispararAcaoParaSala(sala, encontrada, dados.contexto || { usuario: 'Teclado', qtd: 1 }, Boolean(dados.forcar));
        }
        return;
      }

      if (dados.tipo === 'limpar_fila_acoes') {
        enviarParaSala(sala, { tipo: 'limpar_fila_acoes', tela: dados.tela ? Number(dados.tela) : null });
        return;
      }

      if (dados.tipo === 'overlay_ativo') {
        ws.isOverlay = Boolean(dados.ativo);
        const temOverlayAtivo = Array.from(sala.clientes).some(
          (c) => c.readyState === WebSocket.OPEN && c.isOverlay
        );
        enviarParaSala(sala, { tipo: 'estado_overlay_ativo', ativo: temOverlayAtivo });
        return;
      }

      if (dados.tipo === 'conectar_live') {
        conectarLive(sala, dados.usuario);
        return;
      }

      if (dados.tipo === 'desconectar_live') {
        desconectarLive(sala);
        return;
      }

      if (dados.tipo === 'simular_combo_30x') {
        const groupIdTeste = `teste-${Date.now()}`;
        const sequencia = [1, 2, 3, 5, 8, 12, 16, 20, 25, 29, 30, 30];
        sequencia.forEach((count, i) => {
          setTimeout(() => {
            processarEventoGift(sala, {
              msgId: `${groupIdTeste}-${i}`,
              groupId: groupIdTeste,
              giftId: 5655,
              giftName: 'gg',
              diamondCount: 1,
              repeatCount: count,
              repeatEnd: i === sequencia.length - 1,
              uniqueId: 'ber_cria27',
              profilePictureUrl: ''
            });
          }, i * 180);
        });
        return;
      }

      if (dados.tipo === 'curtida') {
        const usuario = String(dados.usuario || 'Anônimo');
        const avatar = String(dados.avatar || '');
        const qtd = Math.max(1, Number(dados.quantidade ?? dados.delta) || 1);
        sala.statsLive.likes += qtd;
        sala.metaLikesAcoes = (Number(sala.metaLikesAcoes) || 0) + qtd;
        registrarTopCurtida(sala, usuario, avatar, qtd);
        registrarRecente(sala, 'like', `${usuario} curtiu (+${qtd} likes)`);
        acionarGatilhosAcoes(sala, 'like', { usuario, deltaLikes: qtd, qtd: sala.metaLikesAcoes });
        agendarBroadcastLikes(sala, 150);
        agendarSaveSala(sala);
        return;
      }

      if (dados.tipo === 'reset_tops') {
        cancelarBroadcastLikes(sala.id);
        sala.tops = { curtidas: [], presentes: [], combos: [], maiorPresente: null };
        sala.combosAtivos.clear();
        enviarTops(sala);
        agendarSaveSala(sala, 100);
        enviarParaSala(sala, { tipo: 'reset_tops' });
        return;
      }

      if (dados.tipo === 'reset_top_likes') {
        cancelarBroadcastLikes(sala.id);
        sala.tops.curtidas = [];
        enviarTops(sala);
        agendarSaveSala(sala, 100);
        enviarParaSala(sala, { tipo: 'reset_top_likes' });
        return;
      }

      if (dados.tipo === 'reset_top_coins') {
        sala.tops.presentes = [];
        enviarTops(sala);
        agendarSaveSala(sala, 100);
        enviarParaSala(sala, { tipo: 'reset_top_coins' });
        return;
      }

      if (dados.tipo === 'reset_top_combo') {
        sala.tops.combos = [];
        sala.combosAtivos.clear();
        enviarTops(sala);
        agendarSaveSala(sala, 100);
        enviarParaSala(sala, { tipo: 'reset_top_combo' });
        return;
      }

      if (dados.tipo === 'reset_top_gift') {
        sala.tops.maiorPresente = null;
        enviarTops(sala);
        agendarSaveSala(sala, 100);
        enviarParaSala(sala, { tipo: 'reset_top_gift' });
        return;
      }

      if (dados.tipo === 'atualizar_config_tops' && dados.config) {
        sala.configTops = mesclarConfigTops(sala.configTops, dados.config);
        enviarConfigTops(sala);
        agendarSaveSala(sala);
        return;
      }

      if (dados.tipo === 'testar_tops') {
        enviarParaSala(sala, { tipo: 'testar_tops' });
        return;
      }

      if (dados.tipo === 'atualizar_estilo_timer' && dados.estilo) {
        sala.estiloTimer = { ...sala.estiloTimer, ...dados.estilo };
        enviarEstiloTimer(sala);
        agendarSaveSala(sala);
        return;
      }

      if (dados.tipo === 'atualizar_regras_tempo' && dados.regras) {
        const segMoeda = Number(dados.regras.segundosPorMoeda);
        const segSeg = Number(dados.regras.segundosPorSeguidor);
        if (Number.isFinite(segMoeda) && segMoeda >= 0) {
          sala.regrasTempo.segundosPorMoeda = Number(segMoeda.toFixed(2));
        }
        if (Number.isFinite(segSeg) && segSeg >= 0) {
          sala.regrasTempo.segundosPorSeguidor = Number(segSeg.toFixed(2));
        }
        enviarRegrasTempo(sala);
        agendarSaveSala(sala);
        return;
      }

      if (dados.tipo === 'alternar_modo_infinito') {
        sala.cronometro.modoInfinito = Boolean(dados.ativo);
        if (sala.cronometro.modoInfinito) sala.cronometro.travado = false;
        else pararResgateInfinito(sala);
        enviarEstadoCronometro(sala);
        enviarParaSala(sala, { tipo: 'alternar_modo_infinito', ativo: sala.cronometro.modoInfinito });
        agendarSaveSala(sala);
        return;
      }

      if (dados.tipo === 'iniciar_resgate_infinito') {
        iniciarResgateInfinito(sala, dados.segundos ?? sala.cronometro.segundos);
        return;
      }

      if (dados.tipo === 'cronometro_zerado') {
        if (sala.cronometro.modoInfinito) {
          iniciarResgateInfinito(sala, 1);
        } else {
          pararResgateInfinito(sala);
          sala.cronometro.segundos = 0;
          sala.cronometro.travado = true;
          sala.acumuladorDecimal = 0;
          enviarEstadoCronometro(sala);
          agendarSaveSala(sala);
        }
        return;
      }

      if (dados.tipo === 'comando_cronometro') {
        aplicarComandoCronometro(sala, dados);
        return;
      }

      if (dados.tipo === 'resetar_cronometro') {
        pararResgateInfinito(sala);
        const segs = Number(dados.segundos);
        sala.cronometro.segundos = Number.isFinite(segs) && segs > 0 ? Math.round(segs) : TEMPO_PADRAO_SEGUNDOS;
        sala.cronometro.travado = false;
        sala.cronometro.pausado = false;
        sala.acumuladorDecimal = 0;
        enviarEstadoCronometro(sala);
        agendarSaveSala(sala);
        return;
      }

      if (dados.tipo === 'definir_cronometro') {
        pararResgateInfinito(sala);
        const seg = Number(dados.segundos);
        if (Number.isFinite(seg) && seg >= 0) {
          sala.cronometro.segundos = Math.round(seg);
          sala.cronometro.travado = sala.cronometro.segundos === 0 && !sala.cronometro.modoInfinito;
          sala.acumuladorDecimal = 0;
          enviarEstadoCronometro(sala);
        }
        agendarSaveSala(sala);
        return;
      }

      const estaTravado = sala.cronometro.travado && !sala.cronometro.modoInfinito;

      if (dados.tipo === 'presente') {
        if (sala.resgateAtivo) pararResgateInfinito(sala);
        const qtd = Math.max(1, Number(dados.quantidade) || 1);
        const multMoeda = Math.max(0, numeroFinito(sala.regrasTempo.segundosPorMoeda, 1));
        const moedasInformadas = Number(dados.moedas);
        const moedas = Number.isFinite(moedasInformadas) && moedasInformadas > 0
          ? Math.round(moedasInformadas)
          : qtd;

        sala.statsLive.presentes += qtd;
        sala.statsLive.diamantes += moedas;
        registrarTopPresente(sala, dados.usuario || 'Alguém', dados.avatar || '', moedas, qtd);

        const moedasUnit = qtd > 0 ? moedas / qtd : moedas;
        const iconeTopGift = normalizarIconeLocal(dados.icone);
        registrarTopGift(sala, dados.usuario || 'Alguém', dados.avatar || '', dados.presente || 'Presente', iconeTopGift || '', moedasUnit);

        // registrarTopCombo apenas para combos reais (>=2); evita criar
        // entrada de combo fantasma quando qtd=1 (1 moeda)
        if (qtd >= 2) {
          registrarTopCombo(
            sala,
            `manual:${dados.usuario || 'Alguém'}:${dados.presente || 'Presente'}`,
            dados.usuario || 'Alguém',
            dados.avatar || '',
            dados.presente || 'Presente',
            iconeTopGift || '',
            qtd,
            moedas,
            true
          );
        }

        let segsEsperados = 0;
        if (estaTravado) {
          segsEsperados = 0;
        } else {
          segsEsperados = Math.max(0, Math.round(moedas * multMoeda));
          if (segsEsperados > 0) somarSegundosComFracao(sala, segsEsperados);
        }

        enviarStats(sala);
        enviarTops(sala);
        enviarEstadoCronometro(sala);
        agendarSaveSala(sala);

        enviarParaSala(sala, {
          tipo: 'presente',
          usuario: String(dados.usuario || 'Alguém'),
          avatar: String(dados.avatar || ''),
          icone: iconeTopGift || String(dados.avatar || ''),
          presente: String(dados.presente || 'Presente'),
          quantidade: qtd,
          combo: qtd,
          moedas,
          moedasUnit,
          segundos: segsEsperados,
          semIconeBase: !iconeTopGift,
          prioridadeReal: true,
          cronometroTravado: estaTravado
        });

        acionarGatilhosAcoes(sala, 'gift', {
          usuario: dados.usuario || 'Alguém',
          giftId: dados.giftId || '',
          presente: dados.presente || 'Presente',
          qtd,
          moedas,
          moedasUnit,
          finalizado: true
        });
        return;
      }

      if (dados.tipo === 'seguidor') {
        if (sala.resgateAtivo && !dados.simulado) pararResgateInfinito(sala);
        let segs = 0;
        if (estaTravado) {
          segs = 0;
        } else if (!dados.simulado) {
          segs = Math.max(0, Math.round(numeroFinito(sala.regrasTempo.segundosPorSeguidor, 1)));
          if (segs > 0) somarSegundosComFracao(sala, segs);
        }
        enviarEstadoCronometro(sala);
        if (!dados.simulado) {
          enviarParaSala(sala, {
            tipo: 'seguidor',
            usuario: String(dados.usuario || 'Seguidor'),
            avatar: String(dados.avatar || ''),
            segundos: segs,
            prioridadeReal: true,
            cronometroTravado: estaTravado
          });
          agendarSaveSala(sala);
          acionarGatilhosAcoes(sala, 'follow', { usuario: dados.usuario || 'Seguidor', qtd: 1 });
        }
      }
    } catch (e) {
      console.error('Mensagem inválida recebida:', e.message);
    }
  });

  ws.on('close', () => {
    const eraOverlay = Boolean(ws.isOverlay);
    const tinhaTelaAcoes = Number(ws.telaAcoes) > 0;
    sala.clientes.delete(ws);
    if (tinhaTelaAcoes) enviarEstadoTelasAcoes(sala);
    if (eraOverlay) {
      const aindaTemOverlay = Array.from(sala.clientes).some(
        (c) => c.readyState === WebSocket.OPEN && c.isOverlay
      );
      enviarParaSala(sala, { tipo: 'estado_overlay_ativo', ativo: aindaTemOverlay });
    }
  });
});

function encerrarComSave(sinal) {
  console.log(`[SAVE] Recebido ${sinal}, salvando salas...`);
  salas.forEach((sala) => salvarEstadoSalaAgora(sala));
  process.exit(0);
}

process.on('SIGINT', () => encerrarComSave('SIGINT'));
process.on('SIGTERM', () => encerrarComSave('SIGTERM'));

garantirAdminInicial();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`SL Infinite rodando em http://0.0.0.0:${PORT}`);
});
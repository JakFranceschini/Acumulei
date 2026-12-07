import { useState, useEffect, useRef, useCallback, useMemo, Children, cloneElement } from "react";
import { createPortal, flushSync } from "react-dom";
import { initializeApp } from "@firebase/app";
import { getDatabase, ref, get, update } from "@firebase/database";
import ativosPadrao from "./data/ativos.json";
import proventosPadrao from "./data/proventos.json";
import evolucaoPadrao from "./data/evolucao.json";

const SHEET_BASE =
  "https://docs.google.com/spreadsheets/d/1sSujoT_tUBA0bHWRpn0aDf59cGpU0tTg3AVzBnFgbUo/export?format=csv&gid=";

const SHEET_GIDS = {
  ativos: "0",
};

const LOCAL_STORAGE_KEY = "acumulei_dados_locais";
const DOLAR_CACHE_KEY = "acumulei_ultimo_dolar";
const COTACOES_CACHE_KEY = "acumulei_ultimas_cotacoes";
const SIMULADOR_VALOR_KEY = "acumulei_valor_simulador";

function lerCacheCotacoes() {
  try { return JSON.parse(localStorage.getItem(COTACOES_CACHE_KEY)) ?? []; } catch { return []; }
}
function salvarCacheCotacoes(linhas) {
  try { localStorage.setItem(COTACOES_CACHE_KEY, JSON.stringify(linhas)); } catch { /* sem espaço/permissão */ }
}

const ENV = (typeof import.meta !== "undefined" && import.meta.env) || {};
const firebaseConfig = {
  apiKey:            ENV.VITE_FIREBASE_API_KEY            ?? "AIzaSyCUuuo5LtLCPrQUnW99wJnFVvtVrbhkm2A",
  authDomain:        ENV.VITE_FIREBASE_AUTH_DOMAIN        ?? "acumulei-97342.firebaseapp.com",
  databaseURL:       ENV.VITE_FIREBASE_DATABASE_URL       ?? "https://acumulei-97342-default-rtdb.firebaseio.com",
  projectId:         ENV.VITE_FIREBASE_PROJECT_ID         ?? "acumulei-97342",
  storageBucket:     ENV.VITE_FIREBASE_STORAGE_BUCKET     ?? "acumulei-97342.firebasestorage.app",
  messagingSenderId: ENV.VITE_FIREBASE_MESSAGING_SENDER_ID ?? "340933560074",
  appId:             ENV.VITE_FIREBASE_APP_ID             ?? "1:340933560074:web:4c37a408de5f85969d5cf3",
  measurementId:     ENV.VITE_FIREBASE_MEASUREMENT_ID     ?? "G-6GJDNWWN5F",
};

const SEED_ATIVOS_URL    = "/dados/ativos.json";
const SEED_PROVENTOS_URL = "/dados/proventos.json";
const SEED_EVOLUCAO_URL  = "/dados/evolucao.json";

function dadosLocaisPadrao() {
  return {
    ativos: { ...ativosPadrao },
    reserva_atual: 0,
    metas: { stocks: 0, reits: 0, acoes: 0, fiis: 0, bitcoins: 0, reservas: 0 },
    proventos: [...proventosPadrao],

    evolucao: [...evolucaoPadrao],
    rentabilidade: [],
    financas: [],
  };
}

const CLASSES_ATIVOS = [
  { classe: "stock",   titulo: "Stocks",   sufixo: "stocks"   },
  { classe: "reit",    titulo: "REITs",    sufixo: "reits"    },
  { classe: "acao",    titulo: "Ações",    sufixo: "acoes"    },
  { classe: "fii",     titulo: "FIIs",     sufixo: "fiis"     },
  { classe: "bitcoin", titulo: "Bitcoins", sufixo: "bitcoins" },
];

const ALOCACAO_CLASSES = [
  ...CLASSES_ATIVOS.map(({ sufixo, titulo }) => ({ sufixo, titulo })),
  { sufixo: "reservas", titulo: "Reserva" },
];

const ABAS_ATIVOS = [
  ...CLASSES_ATIVOS.map(c => ({ id: c.classe, titulo: c.titulo })),
  { id: "reserva", titulo: "Reserva" },
];

const PAGINAS = [
  { id: "patrimonio",  titulo: "Patrimônio" },
  { id: "alocacao",    titulo: "Alocação"   },
  { id: "ativos",      titulo: "Ativos"     },
  { id: "retornos",    titulo: "Retornos"   },
  { id: "lancamentos", titulo: "Lançamentos" },
  { id: "financas",    titulo: "Finanças"    },
];


// Efeito da troca de página por gesto (mobile): deslize elástico.
// s = -1 (arrasto p/ esquerda) ou +1 (p/ direita); p = progresso 0..1; W = largura da tela; oy = centro visível
function aplicarDeslize(m, s, p, W, oy) {
  m.style.transformOrigin = `50% ${oy}px`;
  m.style.transform = `translate3d(${s * p * W * 0.9}px, 0, 0) skewX(${-s * p * 5}deg)`;
  m.style.opacity = String(1 - p * 0.8);
}

const COR_ALTA        = "var(--pos)";
const COR_BAIXA       = "var(--neg)";

function toFloat(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  let s = String(v ?? "0").trim();
  // Formato pt-BR: "1.234,56" -> "1234.56". Sem vírgula, o ponto continua sendo decimal.
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = parseFloat(s);
  return isNaN(n) ? 0 : n;
}

function fmtBRL(v) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
}

function fmtUSD(v) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(v);
}

function formatarBRLInput(raw) {
  const digitos = String(raw ?? "").replace(/\D/g, "");
  if (!digitos) return "";
  const centavos = parseInt(digitos, 10);
  return (centavos / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function parseBRLInput(formatado) {
  const s = String(formatado ?? "").trim();
  if (!s) return 0;
  const n = parseFloat(s.replace(/\./g, "").replace(",", "."));
  return isNaN(n) ? 0 : n;
}

function formatarBRLInputSigned(raw) {
  const str = String(raw ?? "");
  const negativo = str.includes("-");
  const digitos = str.replace(/\D/g, "");
  if (!digitos) return negativo ? "-" : "";
  const centavos = parseInt(digitos, 10);
  const formatado = (centavos / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return negativo ? `-${formatado}` : formatado;
}

function parseBRLInputSigned(formatado) {
  const s = String(formatado ?? "").trim();
  if (!s || s === "-") return 0;
  const negativo = s.startsWith("-");
  const n = parseFloat(s.replace(/^-/, "").replace(/\./g, "").replace(",", "."));
  if (isNaN(n)) return 0;
  return negativo ? -n : n;
}

function formatarUSDInput(raw) {
  const digitos = String(raw ?? "").replace(/\D/g, "");
  if (!digitos) return "";
  const centavos = parseInt(digitos, 10);
  return (centavos / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function parseUSDInput(formatado) {
  const s = String(formatado ?? "").trim();
  if (!s) return 0;
  const n = parseFloat(s.replace(/,/g, ""));
  return isNaN(n) ? 0 : n;
}

function ehClasseEmDolar(classe) {
  return CLASSES_EM_DOLAR.includes(String(classe ?? "").toLowerCase().trim());
}

function formatarMoedaInput(raw, classe) {
  return ehClasseEmDolar(classe) ? formatarUSDInput(raw) : formatarBRLInput(raw);
}

function parseMoedaInput(formatado, classe) {
  return ehClasseEmDolar(classe) ? parseUSDInput(formatado) : parseBRLInput(formatado);
}

function sinal(v) { return v > 0 ? "+" : ""; }

function sinalCompleto(v) { return v > 0 ? "+" : v < 0 ? "-" : ""; }

function corVar(v) {
  if (v > 0) return "var(--n-pos)";
  if (v < 0) return "var(--n-neg)";
  return "var(--n-ink)";
}

function calcularRentabilidadeComDiferenca(rentabilidadeBase) {
  const linhas = (rentabilidadeBase ?? [])
    .map(r => ({ ano: String(r.ano ?? "").trim(), valor: toFloat(r.valor) }))
    .filter(r => r.ano)
    .sort((a, b) => parseInt(a.ano, 10) - parseInt(b.ano, 10));

  return linhas.map((r, i) => ({
    ano: r.ano,
    valor: r.valor,
    diferenca: i === 0 ? null : r.valor - linhas[i - 1].valor,
  }));
}

function calcularEvolucaoComDiferenca(evolucaoBase, totalPatrimonioAtual) {
  const anoAtual = String(new Date().getFullYear());

  const linhas = (evolucaoBase ?? [])
    .map(r => ({ ano: String(r.ano ?? "").trim(), valor: toFloat(r.valor) }))
    .filter(r => r.ano)
    .sort((a, b) => parseInt(a.ano, 10) - parseInt(b.ano, 10));

  if (totalPatrimonioAtual != null) {
    const idxAtual = linhas.findIndex(r => r.ano === anoAtual);
    if (idxAtual >= 0) {
      linhas[idxAtual] = { ano: anoAtual, valor: totalPatrimonioAtual };
    } else {
      linhas.push({ ano: anoAtual, valor: totalPatrimonioAtual });
      linhas.sort((a, b) => parseInt(a.ano, 10) - parseInt(b.ano, 10));
    }
  }

  return linhas.map((r, i) => ({
    ano: r.ano,
    valor: r.valor,
    diferenca: i === 0 ? r.valor : r.valor - linhas[i - 1].valor,
  }));
}

function parseCSV(text) {
  const lines = text.trim().split("\n");
  if (lines.length < 1) return [];
  const headers = lines[0].split(",").map(h => h.trim().replace(/^"|"$/g, ""));
  return lines.slice(1).map(line => {
    const vals = [];
    let cur = "", inQ = false;
    for (const ch of line) {
      if (ch === '"') { inQ = !inQ; }
      else if (ch === "," && !inQ) { vals.push(cur); cur = ""; }
      else cur += ch;
    }
    vals.push(cur);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (vals[i] ?? "").trim().replace(/^"|"$/g, ""); });
    return obj;
  });
}

async function fetchSheet(gid) {
  const r = await fetch(SHEET_BASE + gid, { cache: "no-store" });
  const t = await r.text();
  return parseCSV(t);
}

// ─── Cotações: Yahoo Finance (candles diários) via Worker próprio ───────────
// Publique o arquivo cotacoes-worker.js na Cloudflare (grátis) e cole a URL aqui.
// Enquanto estiver vazio, o app continua usando a planilha do Google como antes.
const COTACOES_API_URL = "https://still-grass-59cd.acumulei.workers.dev";
const COTACOES_LOTE = 20;

// Exceções de símbolo: ticker do app (minúsculo) → símbolo do Yahoo
const SIMBOLOS_YAHOO_EXCECOES = { dolar: "USDBRL=X" };

function simboloYahoo(ticker, classe) {
  const t = String(ticker ?? "").trim();
  if (SIMBOLOS_YAHOO_EXCECOES[t.toLowerCase()]) return SIMBOLOS_YAHOO_EXCECOES[t.toLowerCase()];
  const T = t.toUpperCase();
  if (classe === "acao" || classe === "fii") return `${T}.SA`;   // B3
  if (classe === "bitcoin") return `${T}-BRL`;                    // cripto cotada em reais
  return T.replace(/\./g, "-");                                    // stock / reit (BRK.B → BRK-B)
}

async function buscarLoteCotacoes(simbolos) {
  const r = await fetch(`${COTACOES_API_URL}?s=${encodeURIComponent(simbolos.join(","))}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`cotações: HTTP ${r.status}`);
  return (await r.json()).cotacoes ?? [];
}

// Devolve linhas no mesmo formato da planilha ({ ticker, cotacao, ... }).
// O que a API não trouxer (ou se ela falhar por inteiro) cai na planilha, ativo a ativo.
async function carregarCotacoes(ativosLocais, linhasPlanilha = []) {
  const planilha = linhasPlanilha ?? [];
  if (!COTACOES_API_URL) return planilha;

  const alvos = [
    { ticker: "dolar", simbolo: simboloYahoo("dolar") },
    ...Object.keys(ativosLocais ?? {}).map(ticker => ({
      ticker,
      simbolo: simboloYahoo(ticker, String(ativosLocais[ticker]?.classe ?? "").toLowerCase().trim()),
    })),
  ];
  const simbolos = [...new Set(alvos.map(a => a.simbolo))];
  const lotes = [];
  for (let i = 0; i < simbolos.length; i += COTACOES_LOTE) lotes.push(simbolos.slice(i, i + COTACOES_LOTE));

  const respostas = (await Promise.allSettled(lotes.map(buscarLoteCotacoes)))
    .flatMap(r => (r.status === "fulfilled" ? r.value : []));
  const porSimbolo = new Map(respostas.filter(c => c?.ok && c.cotacao > 0).map(c => [c.simbolo, c]));

  const daApi = alvos.filter(a => porSimbolo.has(a.simbolo)).map(a => {
    const c = porSimbolo.get(a.simbolo);
    return {
      ticker: a.ticker,
      cotacao: c.cotacao,
    };
  });
  const tickersApi = new Set(daApi.map(r => r.ticker.toLowerCase()));
  return [...daApi, ...planilha.filter(r => !tickersApi.has(String(r.ticker ?? "").trim().toLowerCase()))];
}

async function carregarPlanilha() {
  const entries = await Promise.all(
    Object.entries(SHEET_GIDS).map(async ([k, gid]) => [k, await fetchSheet(gid)])
  );
  return Object.fromEntries(entries);
}

function normalizarDadosLocais(salvoBruto) {
  const salvo = { ...(salvoBruto ?? {}) };
  delete salvo.mensagem;
  delete salvo.sucesso;
  delete salvo.metas_financeiras;
  const ativosSalvos = salvo.ativos ?? {};
  const ativos = Object.keys(ativosSalvos).length > 0 ? ativosSalvos : { ...ativosPadrao };
  const proventosSalvos = salvo.proventos ?? [];
  const proventos = proventosSalvos.length > 0 ? proventosSalvos : [...proventosPadrao];
  const evolucaoSalva = salvo.evolucao ?? [];
  const evolucao = evolucaoSalva.length > 0 ? evolucaoSalva : [...evolucaoPadrao];
  const rentabilidade = salvo.rentabilidade ?? [];
  return {
    ...dadosLocaisPadrao(),
    ...salvo,
    ativos,
    proventos,
    evolucao,
    rentabilidade,
    financas: Array.isArray(salvo.financas) ? salvo.financas : Object.values(salvo.financas ?? {}),
    metas: { ...dadosLocaisPadrao().metas, ...(salvo.metas ?? {}) },
  };
}

function carregarDadosLocais() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return dadosLocaisPadrao();
    return normalizarDadosLocais(JSON.parse(raw));
  } catch {
    return dadosLocaisPadrao();
  }
}

function salvarDadosLocais(dadosLocais) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(dadosLocais));
  } catch (err) {
    console.error("Erro ao salvar dados locais:", err);
  }
}

const firebaseApp = initializeApp(firebaseConfig);
const db = getDatabase(firebaseApp);

const ultimoEnviadoNuvem = {};

async function carregarDadosLocaisNuvem() {
  try {
    const snapshot = await get(ref(db, "dadosLocais"));
    const data = snapshot.val();
    if (data && typeof data === "object") {
      Object.keys(data).forEach(k => { ultimoEnviadoNuvem[k] = JSON.stringify(data[k]); });
      return data;
    }
    return {};
  } catch (err) {
    console.error("Erro ao carregar dados da nuvem:", err);
    return null;
  }
}

async function salvarDadosLocaisNuvem(dadosLocais) {
  try {
    const mudou = {};
    Object.keys(dadosLocais).forEach(k => {
      if (dadosLocais[k] === undefined) return;
      if (ultimoEnviadoNuvem[k] !== JSON.stringify(dadosLocais[k])) mudou[k] = dadosLocais[k];
    });
    if (Object.keys(mudou).length === 0) return;
    await update(ref(db, "dadosLocais"), mudou);
    Object.keys(mudou).forEach(k => { ultimoEnviadoNuvem[k] = JSON.stringify(mudou[k]); });
  } catch (err) {
    console.error("Erro ao salvar dados na nuvem:", err);
  }
}

const CLASSES_EM_DOLAR = ["stock", "reit"];

const NOVO_ATIVO_MARCADOR = "__novo_ativo__";

function calcularTaxaDolar(ativosPlanilha) {
  const linhaMoeda = (ativosPlanilha ?? []).find(
    row => String(row.ticker ?? "").trim().toLowerCase() === "dolar"
  );
  const atual = linhaMoeda ? toFloat(linhaMoeda.cotacao) : 0;
  try {
    if (atual > 0) { localStorage.setItem(DOLAR_CACHE_KEY, String(atual)); return atual; }
    const salvo = parseFloat(localStorage.getItem(DOLAR_CACHE_KEY));
    if (salvo > 0) return salvo;
  } catch { /* localStorage indisponível */ }
  return atual > 0 ? atual : 1;
}

function buscarExtraAtivo(ativosExtra, ticker) {
  const alvo = String(ticker ?? "").trim();
  if (!alvo) return {};
  if (ativosExtra?.[alvo]) return ativosExtra[alvo];
  const chaveLower = alvo.toLowerCase();
  const chaveEncontrada = Object.keys(ativosExtra ?? {}).find(
    k => k.toLowerCase() === chaveLower
  );
  return chaveEncontrada ? ativosExtra[chaveEncontrada] : {};
}

function montarAtivos(ativosPlanilha, dadosLocais) {

  const taxaDolar = calcularTaxaDolar(ativosPlanilha);

  const tickersDaPlanilha = new Set(
    (ativosPlanilha ?? [])
      .filter(row => String(row.ticker ?? "").trim().toLowerCase() !== "dolar")
      .map(row => String(row.ticker ?? "").trim().toLowerCase())
  );

  const linhas = [
    ...(ativosPlanilha ?? [])
      .filter(row => String(row.ticker ?? "").trim().toLowerCase() !== "dolar")
      .map(row => ({
        ticker: String(row.ticker ?? "").trim(),
        cotacao: toFloat(row.cotacao),
      })),
    ...Object.keys(dadosLocais.ativos ?? {})
      .filter(ticker => !tickersDaPlanilha.has(String(ticker).toLowerCase()))
      .map(ticker => ({
        ticker: String(ticker).trim(),
        cotacao: toFloat(dadosLocais.ativos[ticker]?.cotacao),
      })),
  ];

  const semPercentuais = linhas.map(({ ticker, cotacao }) => {
    const extra = buscarExtraAtivo(dadosLocais.ativos, ticker);
    const quantidade = toFloat(extra.quantidade);
    const preco_medio = toFloat(extra.preco_medio);
    const classe = String(extra.classe || "").toLowerCase().trim();

    const ehDolar = CLASSES_EM_DOLAR.includes(classe);
    const taxa = ehDolar ? taxaDolar : 1;
    const dolar_compra = ehDolar ? toFloat(extra.dolar_compra) : 0;
    // Aportado usa o dólar médio da compra (fixo). Se não informado, cai no dólar atual (comportamento antigo).
    const taxaCompra = ehDolar ? (dolar_compra > 0 ? dolar_compra : taxaDolar) : 1;
    const total_investido = quantidade * preco_medio * taxaCompra;
    const total_atual = quantidade * cotacao * taxa;
    const variacao_total = total_atual - total_investido;
    const variacao_percentual = total_investido > 0 ? (variacao_total / total_investido) * 100 : 0;

    return {
      ticker,
      cotacao,
      nome: extra.nome || ticker,
      classe,
      quantidade,
      preco_medio,
      dolar_compra,
      porcentagem_meta: toFloat(extra.porcentagem_meta),
      total_investido,
      total_atual,
      variacao_total,
      variacao_percentual,
    };
  });

  const totalPorClasse = {};
  semPercentuais.forEach(a => {
    totalPorClasse[a.classe] = (totalPorClasse[a.classe] ?? 0) + a.total_atual;
  });

  return semPercentuais.map(a => {
    const totalClasse = totalPorClasse[a.classe] ?? 0;
    const porcentagem_atual = totalClasse > 0 ? (a.total_atual / totalClasse) * 100 : 0;
    const porcentagem_sobrando_faltando = porcentagem_atual - a.porcentagem_meta;
    return { ...a, porcentagem_atual, porcentagem_sobrando_faltando };
  });
}

function calcularTotais(ativos, reservaAtual, taxaDolar) {
  const t = {};
  let totalInvestimentos = 0;
  let aportadoInvestimentos = 0;

  CLASSES_ATIVOS.forEach(({ classe, sufixo }) => {
    const doClasse = ativos.filter(a => a.classe === classe);
    const total      = doClasse.reduce((s, a) => s + a.total_atual, 0);
    const aportado   = doClasse.reduce((s, a) => s + a.total_investido, 0);
    t[`total_${sufixo}`]          = total;
    t[`total_aportado_${sufixo}`] = aportado;
    t[`diferenca_${sufixo}`]      = total - aportado;
    totalInvestimentos      += total;
    aportadoInvestimentos   += aportado;
  });

  const totalPatrimonio    = totalInvestimentos + reservaAtual;
  const aportadoPatrimonio = aportadoInvestimentos + reservaAtual;
  t.total_patrimonio             = totalPatrimonio;
  t.total_aportado               = aportadoPatrimonio;
  t.total_diferenca_patrimonio   = totalPatrimonio - aportadoPatrimonio;
  t.total_patrimonio_usd         = taxaDolar > 0 ? totalPatrimonio / taxaDolar : 0;
  t.taxa_dolar                   = taxaDolar;
  // Ativos em dólar (stocks e reits): aportado e atual em USD, sem o efeito da cotação do dólar.
  const ativosDolar = ativos.filter(a => CLASSES_EM_DOLAR.includes(a.classe));
  t.aportado_dolarizado_usd      = ativosDolar.reduce((s, a) => s + a.quantidade * a.preco_medio, 0);
  t.total_dolarizado_usd         = ativosDolar.reduce((s, a) => s + a.quantidade * a.cotacao, 0);

  // Investido no Brasil (ações, FIIs e reserva), convertido para dólar pela cotação atual.
  const aportadoBrasil = toFloat(t.total_aportado_acoes) + toFloat(t.total_aportado_fiis) + reservaAtual;
  t.aportado_brasil_usd          = taxaDolar > 0 ? aportadoBrasil / taxaDolar : 0;

  t.total_investimentos          = totalInvestimentos;
  return [t];
}

function calcularAlocacao(totais, reservaAtual, metas) {
  const t = totais[0] ?? {};
  const totalPatrimonio = toFloat(t.total_patrimonio);
  const a = {};

  ALOCACAO_CLASSES.forEach(({ sufixo }) => {
    const valorAtual = sufixo === "reservas" ? reservaAtual : toFloat(t[`total_${sufixo}`]);
    const pctAtual    = totalPatrimonio > 0 ? (valorAtual / totalPatrimonio) * 100 : 0;
    const pctIdeal    = toFloat(metas[sufixo]);
    a[`alocacao_atual_${sufixo}`]      = pctAtual;
    a[`alocacao_ideal_${sufixo}`]      = pctIdeal;
    a[`alocacao_diferenca_${sufixo}`]  = pctAtual - pctIdeal;
  });

  return [a];
}

function ListRow({ label, tag, value, valueColor, sub, subColor, onClick, onMouseEnter, onMouseLeave, chevron = false, plain = false, highlight = false, highlightColor }) {
  return (
    <div
      className={`list-row${plain ? " list-row-plain" : ""}${onClick ? " list-row-clickable" : ""}${highlight ? " list-row-filtrado" : ""}`}
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={highlight && highlightColor ? { "--hl-bg": `${highlightColor}22`, "--hl-border": `${highlightColor}80` } : undefined}
    >
      <div className="list-row-left">
        <span className="list-row-label">{label}</span>
        {tag && <span className="list-row-tag">{tag}</span>}
      </div>
      <div className="list-row-right">
        <div className="list-row-values">
          <span className="list-row-value" style={valueColor ? { color: valueColor } : {}}><Anim txt={value} /></span>
          {sub && <span className="list-row-sub" style={subColor ? { color: subColor } : {}}>{sub}</span>}
        </div>
        {chevron && (
          <svg className="list-row-chevron" width="7" height="12" viewBox="0 0 7 12" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M1 1l5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>
    </div>
  );
}

function Spinner() {
  return (
    <div className="spinner-wrap">
      <div className="spinner" />
    </div>
  );
}

function Loading({ tema }) {
  const [logoErr, setLogoErr] = useState(false);

  return (
    <div className="loading-page">
      <div className="loading-box">
        {logoErr ? (
          <div className="loading-logo loading-logo-breathe">V</div>
        ) : (
          <img
            src="/assets/logo.png"
            alt="Acumulei logo"
            onError={() => setLogoErr(true)}
            className="loading-logo-breathe loading-logo-img"
          />
        )}
        <Spinner />
        <p className="loading-texto">Carregando dados…</p>
      </div>
    </div>
  );
}

function LogoAtivo({ ticker, size = 72, offsetX = 0, className = "" }) {
  const [src, setSrc] = useState(() => `/logos_ativos/${String(ticker).toUpperCase()}.png`);
  const [estagio, setEstagio] = useState("local");

  useEffect(() => {
    setSrc(`/logos_ativos/${String(ticker).toUpperCase()}.png`);
    setEstagio("local");
  }, [ticker]);

  function handleErro() {
    setEstagio("letra");
  }

  if (estagio === "letra") {
    return (
      <div className={className} style={{
        width: size, height: size, background: "var(--accent)",
        borderRadius: 14, display: "flex", alignItems: "center",
        justifyContent: "center", fontSize: size * 0.42,
        fontWeight: 500, color: "var(--on-accent)", flexShrink: 0,
        marginLeft: offsetX,
        fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", sans-serif'
      }}>
        {String(ticker)[0]}
      </div>
    );
  }
  return (
    <img
      className={className}
      src={src}
      alt={ticker}
      width={size} height={size}
      onError={handleErro}
      style={{ borderRadius: Math.min(12, size * 0.3), objectFit: "contain", flexShrink: 0, marginLeft: offsetX }}
    />
  );
}

// Mantém o popup montado por um instante após fechar, para tocar a animação de saída.
function usePresenca(aberto, ms = 220) {
  const [montado, setMontado] = useState(aberto);
  useEffect(() => {
    if (aberto) { setMontado(true); return; }
    const t = setTimeout(() => setMontado(false), ms);
    return () => clearTimeout(t);
  }, [aberto, ms]);
  return aberto || montado;
}

function Navbar({ scrolled, ativos, onSelectTicker, pagina, onNavigate, tema, onAlternarTema }) {
  const [logoErr, setLogoErr]       = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery]           = useState("");
  const [menuAberto, setMenuAberto] = useState(false);
  const menuVisivel = usePresenca(menuAberto);
  const searchRef                   = useRef(null);
  const inputRef                    = useRef(null);
  const menuRef                     = useRef(null);
  const navRef                      = useRef(null);
  const [menuTop, setMenuTop]       = useState(0);

  useEffect(() => {
    if (!searchOpen) return;
    const handler = (e) => {
      if (!e.target.closest(".navbar") && !e.target.closest(".navbar-search-box")) {
        setSearchOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [searchOpen]);

  useEffect(() => {
    if (!menuAberto) return;
    const medir = () => {
      const r = navRef.current?.getBoundingClientRect();
      if (r) setMenuTop(r.bottom + 8);
    };
    medir();
    const fechar = () => setMenuAberto(false);
    const onKey = (e) => { if (e.key === "Escape") setMenuAberto(false); };
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", medir);
    window.addEventListener("scroll", fechar, { passive: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", medir);
      window.removeEventListener("scroll", fechar);
    };
  }, [menuAberto]);

  useEffect(() => {
    if (searchOpen) setTimeout(() => inputRef.current?.focus(), 50);
  }, [searchOpen]);

  const searchBoxVisivel = searchOpen;
  const [searchBoxPos, setSearchBoxPos] = useState(null);
  const searchBoxRef    = useRef(null);
  const searchOffsetRef = useRef(0);
  const SEARCH_GAP      = 10; // px entre a barra superior e a caixa de busca

  // Confere a posição real da caixa e corrige qualquer diferença em relação ao espaçamento desejado
  useEffect(() => {
    if (!searchBoxPos) return;
    const nav = navRef.current?.getBoundingClientRect();
    const box = searchBoxRef.current?.getBoundingClientRect();
    if (!nav || !box) return;
    const delta = (nav.bottom + SEARCH_GAP) - box.top;
    if (Math.abs(delta) > 0.5) {
      searchOffsetRef.current += delta;
      setSearchBoxPos(p => (p ? { ...p, top: p.top + delta } : p));
    }
  }, [searchBoxPos]);

  useEffect(() => {
    if (!searchBoxVisivel) { setSearchBoxPos(null); return; }
    const medir = () => {
      const nav = navRef.current?.getBoundingClientRect();
      const inp = searchRef.current?.getBoundingClientRect();
      if (!nav || !inp) return;
      setSearchBoxPos({ top: nav.bottom + SEARCH_GAP + searchOffsetRef.current, left: inp.left, width: inp.width, navLeft: nav.left, navRight: nav.right });
    };
    medir();
    const nav = navRef.current;
    const ro = typeof ResizeObserver !== "undefined" && nav ? new ResizeObserver(medir) : null;
    if (ro) ro.observe(nav);
    nav?.addEventListener("transitionend", medir);
    window.addEventListener("resize", medir);
    window.addEventListener("scroll", medir, { passive: true });
    return () => {
      ro?.disconnect();
      nav?.removeEventListener("transitionend", medir);
      window.removeEventListener("resize", medir);
      window.removeEventListener("scroll", medir);
    };
  }, [searchBoxVisivel, scrolled]);

  const resultados = query.trim().length >= 1
    ? (ativos ?? []).filter(a =>
        String(a.ticker ?? "").toLowerCase().includes(query.toLowerCase()) ||
        String(a.nome   ?? "").toLowerCase().includes(query.toLowerCase())
      ).slice(0, 6)
    : [];

  const [indiceAtivo, setIndiceAtivo] = useState(-1);

  useEffect(() => { setIndiceAtivo(-1); }, [query]);

  useEffect(() => {
    if (indiceAtivo < 0) return;
    searchBoxRef.current
      ?.querySelector(`[data-search-idx="${indiceAtivo}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [indiceAtivo]);

  const selecionarResultado = (a) => {
    const sufixo = CLASSES_ATIVOS.find(
      c => String(a.classe).toLowerCase().trim() === c.classe
    )?.sufixo;

    if (sufixo) onSelectTicker(a.ticker);

    setSearchOpen(false);
    setQuery("");
  };

  const onKeyDownBusca = (e) => {
    if (e.key === "Escape") {
      setSearchOpen(false);
      setQuery("");
      return;
    }
    if (resultados.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndiceAtivo(i => (i + 1) % resultados.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndiceAtivo(i => (i <= 0 ? resultados.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      selecionarResultado(resultados[indiceAtivo >= 0 ? indiceAtivo : 0]);
    }
  };

  return (
    <nav ref={navRef} className={`navbar ${scrolled ? "navbar-scrolled" : ""}`}>
      <div className="navbar-inner">

        <div className="navbar-left">

          {logoErr ? (
            <span className="navbar-logo">V</span>
          ) : (
            <img src="/assets/logo.png" alt="Acumulei" className="navbar-logo-img"
              onError={() => setLogoErr(true)} />
          )}
        </div>

        <div className="navbar-nav">
          <div className="navbar-tabs">
            {PAGINAS.map(p => (
              <button
                key={p.id}
                className={`navbar-tab${pagina === p.id ? " navbar-tab-ativo" : ""}`}
                onClick={() => onNavigate(p.id)}
              >
                {p.titulo}
              </button>
            ))}
          </div>
        </div>

        <div className="navbar-right">

        <div className="navbar-hamburger-wrap" ref={menuRef}>
          <button
            className={`btn-tema navbar-hamburger${menuAberto ? " is-aberto" : ""}`}
            onClick={() => setMenuAberto(o => !o)}
            aria-label={menuAberto ? "Fechar menu" : "Menu de navegação"}
            aria-expanded={menuAberto}
            title={menuAberto ? "Fechar" : "Navegação"}
          >
            <svg className="hamb-icone" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <line className="hamb-linha hamb-linha-1" x1="3" y1="6" x2="21" y2="6" />
              <line className="hamb-linha hamb-linha-2" x1="3" y1="12" x2="21" y2="12" />
              <line className="hamb-linha hamb-linha-3" x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>

          {menuVisivel && createPortal(
            <>
              {/* o fundo começa abaixo da barra, para o botão (X) continuar clicável com o menu aberto */}
              <div className="navbar-menu-backdrop" style={{ top: Math.max(menuTop - 8, 0) }} onClick={() => setMenuAberto(false)} />
              <div className="navbar-menu-dropdown" style={{ top: menuTop }} role="menu" {...(!menuAberto ? { "data-saindo": "" } : {})}>
                {PAGINAS.map(p => (
                  <button
                    key={p.id}
                    role="menuitem"
                    className={`navbar-menu-overlay-item${pagina === p.id ? " is-ativo" : ""}`}
                    onClick={() => { onNavigate(p.id); setMenuAberto(false); }}
                  >
                    {p.titulo}
                  </button>
                ))}
              </div>
            </>,
            document.body
          )}
        </div>

        {pagina === "ativos" && (
        <div style={{ position: "relative" }} ref={searchRef}>
          <button
            className={`btn-tema${searchOpen ? " btn-tema-ativo" : ""}`}
            title="Buscar ativo"
            onClick={() => { setSearchOpen(o => !o); setQuery(""); }}
            aria-label="Buscar ativo"
            aria-expanded={searchOpen}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="6.5" cy="6.5" r="4.5" stroke="currentColor" strokeWidth="1.5"/>
              <line x1="10" y1="10" x2="14" y2="14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </button>

          {searchBoxVisivel && searchBoxPos && createPortal(
            <div
              ref={searchBoxRef}
              className="navbar-search-box"
              style={
                window.innerWidth > 640
                  ? { position: "fixed", top: searchBoxPos.top, left: "auto", right: Math.max(12, document.documentElement.clientWidth - searchBoxPos.navRight), width: 320 }
                  : (Number.isFinite(searchBoxPos.navLeft) && Number.isFinite(searchBoxPos.navRight)
                      ? { top: searchBoxPos.top, left: searchBoxPos.navLeft, width: searchBoxPos.navRight - searchBoxPos.navLeft }
                      : { top: searchBoxPos.top })
              }
            >
              <input
                ref={inputRef}
                className="navbar-search-input"
                placeholder="Buscar ativo..."
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={onKeyDownBusca}
              />

              {resultados.length > 0 && (
                <div className="navbar-search-results">
                  {resultados.map((a, i) => (
                    <button
                      key={i}
                      data-search-idx={i}
                      className={`navbar-search-item${i === indiceAtivo ? " is-ativo" : ""}`}
                      onMouseEnter={() => setIndiceAtivo(i)}
                      onClick={() => selecionarResultado(a)}
                    >
                      <LogoAtivo ticker={a.ticker} size={28} />

                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 1,
                          textAlign: "left"
                        }}
                      >
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 700,
                            color: "var(--color-value)"
                          }}
                        >
                          {a.ticker}
                        </span>

                        <span
                          style={{
                            fontSize: 11,
                            color: "var(--color-label)"
                          }}
                        >
                          {a.nome}
                        </span>
                      </div>

                      <span
                        style={{
                          marginLeft: "auto",
                          fontSize: 11,
                          color: "var(--color-label)"
                        }}
                      >
                        {String(a.classe ?? "")}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {query.trim().length >= 1 && resultados.length === 0 && (
                <div className="navbar-search-results">
                  <div
                    style={{
                      padding: "var(--space-3) var(--space-4)",
                      color: "var(--color-label)",
                      fontSize: 13
                    }}
                  >
                    Nenhum ativo encontrado
                  </div>
                </div>
              )}
            </div>,
            document.body
          )}

          </div>
        )}

        <button
          className="navbar-tema-btn navbar-tema-toggle"
          onClick={onAlternarTema}
          role="switch"
          aria-checked={tema === "dark"}
          aria-label={tema === "dark" ? "Mudar para tema claro" : "Mudar para tema escuro"}
          title={tema === "dark" ? "Tema claro" : "Tema escuro"}
        >
          <svg className="toggle-tema" data-modo={tema} width="62" height="31" viewBox="0 0 64 32" aria-hidden="true">
            <defs>
              <linearGradient id="tema-trilho-claro" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#7f96f5" />
                <stop offset="1" stopColor="#a6b6ff" />
              </linearGradient>
              <linearGradient id="tema-trilho-escuro" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#0b0d19" />
                <stop offset="1" stopColor="#1c2036" />
              </linearGradient>
              <radialGradient id="tema-sol-grad" cx="0.4" cy="0.35" r="0.8">
                <stop offset="0" stopColor="#fff1a0" />
                <stop offset="0.55" stopColor="#ffcf40" />
                <stop offset="1" stopColor="#ff9f1a" />
              </radialGradient>
              <mask id="tema-mascara-lua" maskUnits="userSpaceOnUse" x="0" y="0" width="26" height="26">
                <rect x="0" y="0" width="26" height="26" fill="#fff" />
                <circle className="toggle-tema-corte" cx="7" cy="9" r="9" fill="#000" />
              </mask>
            </defs>
            <rect className="toggle-tema-trilho-claro" x="0.5" y="0.5" width="63" height="31" rx="15.5" fill="url(#tema-trilho-claro)" />
            <rect className="toggle-tema-trilho-escuro" x="0.5" y="0.5" width="63" height="31" rx="15.5" fill="url(#tema-trilho-escuro)" />
            <rect x="0.5" y="0.5" width="63" height="31" rx="15.5" fill="none" stroke="rgba(255,255,255,0.14)" />

            <g className="toggle-tema-nuvens" fill="#fff">
              <circle cx="45" cy="19" r="3.2" />
              <circle cx="50.5" cy="16.5" r="4.8" />
              <circle cx="56" cy="19" r="3.4" />
              <rect x="45" y="18.5" width="11" height="3.7" rx="1.8" />
            </g>
            <g className="toggle-tema-estrelas" fill="#fff">
              <polygon className="s1" points="13.00,6.40 13.95,8.69 16.42,8.89 14.54,10.50 15.12,12.91 13.00,11.62 10.88,12.91 11.46,10.50 9.58,8.89 12.05,8.69" />
              <polygon className="s2" points="23.00,19.20 23.74,20.98 25.66,21.13 24.20,22.39 24.65,24.27 23.00,23.26 21.35,24.27 21.80,22.39 20.34,21.13 22.26,20.98" />
              <circle className="s3" cx="22" cy="11" r="1.1" />
              <circle className="s4" cx="8" cy="20" r="1" />
            </g>

            <g className="toggle-tema-botao">
              <g className="toggle-tema-lua" mask="url(#tema-mascara-lua)">
                <circle cx="13" cy="13" r="12" fill="#fff" />
              </g>
              <g className="toggle-tema-sol">
                <g className="toggle-tema-sol-raios" stroke="#ffc83d" strokeWidth="1.8" strokeLinecap="round">
                  <line x1="22.20" y1="13.00" x2="25.00" y2="13.00" />
                  <line x1="19.51" y1="19.51" x2="21.49" y2="21.49" />
                  <line x1="13.00" y1="22.20" x2="13.00" y2="25.00" />
                  <line x1="6.49" y1="19.51" x2="4.51" y2="21.49" />
                  <line x1="3.80" y1="13.00" x2="1.00" y2="13.00" />
                  <line x1="6.49" y1="6.49" x2="4.51" y2="4.51" />
                  <line x1="13.00" y1="3.80" x2="13.00" y2="1.00" />
                  <line x1="19.51" y1="6.49" x2="21.49" y2="4.51" />
                </g>
                <circle cx="13" cy="13" r="7.4" fill="url(#tema-sol-grad)" />
              </g>
              <g className="toggle-tema-nuvem-sol" fill="#fff">
                <circle cx="12.5" cy="19.6" r="3" />
                <circle cx="17" cy="17.6" r="4.2" />
                <circle cx="21.2" cy="19.8" r="2.9" />
                <rect x="12.5" y="19" width="8.7" height="3.6" rx="1.8" />
              </g>
            </g>
          </svg>
        </button>

        </div>

      </div>

    </nav>
  );
}

function BotaoTopoFlutuante({ scrolled, onTop }) {
  return (
    <button
      className={`btn-topo-flutuante ${scrolled ? "btn-topo-flutuante-visible" : ""}`}
      onClick={onTop}
      title="Voltar ao Topo"
      aria-label="Voltar ao topo"
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 19V5" />
        <path d="M5 12l7-7 7 7" />
      </svg>
    </button>
  );
}

function SeletorForm({ value, onChange, options, placeholder = "Selecione..." }) {
  const [open, setOpen] = useState(false);
  const visivel = usePresenca(open);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 0 });
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const atualizarPos = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({ top: rect.bottom + 6, left: rect.left, width: rect.width });
  }, []);

  useEffect(() => {
    if (!open) return;
    atualizarPos();
    const handleClickFora = (e) => {
      if (
        triggerRef.current && !triggerRef.current.contains(e.target) &&
        menuRef.current && !menuRef.current.contains(e.target)
      ) setOpen(false);
    };
    window.addEventListener("scroll", atualizarPos, true);
    window.addEventListener("resize", atualizarPos);
    document.addEventListener("mousedown", handleClickFora);
    return () => {
      window.removeEventListener("scroll", atualizarPos, true);
      window.removeEventListener("resize", atualizarPos);
      document.removeEventListener("mousedown", handleClickFora);
    };
  }, [open, atualizarPos]);

  const selecionado = options.find(o => o.value === value);

  return (
    <div ref={triggerRef}>
      <button
        type="button"
        className={`form-input form-select${open ? " form-select-aberto" : ""}`}
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
      >
        <span style={{ color: selecionado ? "var(--color-value)" : "var(--color-label)" }}>
          {selecionado ? selecionado.label : placeholder}
        </span>
      </button>
      {visivel && createPortal(
        <div
          ref={menuRef}
          className="dropdown-menu dropdown-menu-flutuante dropdown-menu-select"
          style={{ top: pos.top, left: pos.left, width: pos.width }}
          {...(!open ? { "data-saindo": "" } : {})}
        >
          {options.map(o => (
            <button
              key={o.value}
              type="button"
              className={`dropdown-item${o.value === value ? " is-ativo" : ""}`}
              onClick={() => { onChange(o.value); setOpen(false); }}
            >
              {o.label}
            </button>
          ))}
        </div>,
        document.body
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
//  Visual "notas": cada aba é uma sequência de seções (slides) com uma frase
//  falando dos seus números, um gráfico fino e uma lista curta.
// ═══════════════════════════════════════════════════════════════════════════

const fmtUSDbr = v => `US$ ${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)}`;
const fmtAuto = v => fmtBRL(v);
const num1    = (v, d = 1) => Number(v).toFixed(d).replace(".", ",");
const sBRL0   = v => `${sinalCompleto(v)}${fmtBRL(Math.abs(v))}`;
const sPct    = (v, d = 1) => `${sinalCompleto(v)}${num1(Math.abs(v), d)}%`;
const plural  = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const corN    = v => (v > 0 ? "var(--n-pos)" : v < 0 ? "var(--n-neg)" : undefined);

const ANOS_PROJECAO = 10;

function calcularMediaRentabilidade(rentabilidade) {
  const dados = calcularRentabilidadeComDiferenca(rentabilidade);
  if (dados.length < 2) return 0;
  const acumulada = (dados.reduce((acc, d) => acc * (1 + d.valor / 100), 1) - 1) * 100;
  const anosDecorridos = parseInt(dados[dados.length - 1].ano, 10) - parseInt(dados[0].ano, 10);
  return anosDecorridos > 0 ? acumulada / anosDecorridos : 0;
}

// Juros compostos mês a mês: a taxa anual vira taxa mensal equivalente e o aporte anual é dividido em 12 aportes
// ao fim de cada mês. Aporte médio anual = total aportado hoje ÷ anos de histórico.
function calcularProjecao(totais, rentabilidade, evolucao) {
  const total = toFloat(totais?.[0]?.total_patrimonio);
  const taxaPct = calcularMediaRentabilidade(rentabilidade);
  if (!total || taxaPct === 0) return null;
  const taxa = taxaPct / 100;
  const anoAtual = new Date().getFullYear();
  const aportadoHoje = toFloat(totais?.[0]?.total_aportado);
  const anosCadastrados = (evolucao ?? []).map(r => parseInt(r.ano, 10)).filter(n => !isNaN(n) && n <= anoAtual);
  const anosHistorico = anosCadastrados.length > 0 ? anoAtual - Math.min(...anosCadastrados) + 1 : 0;
  const aporteAnual = anosHistorico > 0 ? aportadoHoje / anosHistorico : 0;
  const taxaMensal = Math.pow(1 + taxa, 1 / 12) - 1;
  let acumulado = total;
  const dados = Array.from({ length: ANOS_PROJECAO }, (_, i) => {
    const n = i + 1;
    for (let m = 0; m < 12; m++) acumulado = acumulado * (1 + taxaMensal) + aporteAnual / 12;
    const aportadoAno = aportadoHoje + aporteAnual * n;
    return { rotulo: String(anoAtual + n), base: aportadoAno, topo: acumulado - aportadoAno, total: acumulado };
  });
  const final = dados[dados.length - 1].total;
  const aportado = dados[dados.length - 1].base;
  return { dados, aporteAnual, taxaPct, final, aportado, juros: final - aportado, pctJuros: final > 0 ? ((final - aportado) / final) * 100 : 0, ano: anoAtual + ANOS_PROJECAO };
}

/* ─────────────── Estrutura: Deck (sequência de seções) e Slide ─────────────── */

function Deck({ children }) {
  const slides = Children.toArray(children).filter(Boolean);
  const refs = useRef([]);

  const ir = i => {
    const reduzir = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    refs.current[i]?.scrollIntoView({ behavior: reduzir ? "auto" : "smooth", block: "start" });
  };

  return (
    <>
      <div className="n-col n-deck">
        {slides.map((s, i) => cloneElement(s, {
          indice: i,
          ultimo: i === slides.length - 1,
          aoProximo: () => ir(i + 1),
          refSlide: el => { refs.current[i] = el; },
        }))}
      </div>
    </>
  );
}

const reduzMovimento = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function Slide({ rotulo, titulo, acao, children, indice, refSlide }) {
  const ref = useRef(null);
  const rev = indice > 0; // a primeira seção entra sozinha; as demais se revelam ao rolar a página
  const [vis, setVis] = useState(() => !rev || reduzMovimento());
  useEffect(() => {
    if (vis) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setVis(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVis(true); io.disconnect(); } }, { threshold: 0.1, rootMargin: "0px 0px -6% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [vis]);
  return (
    <section className={`n-slide${vis ? " is-vis" : ""}`} ref={el => { ref.current = el; refSlide?.(el); }} data-i={indice} data-rev={rev ? "" : undefined}>
      <div className="n-topo">
        <span className="n-rotulo">{rotulo}</span>
        {acao}
      </div>
      {titulo && <h2 className="n-titulo">{titulo}</h2>}
      {children}
    </section>
  );
}

// Bloco que se revela ao entrar na tela, igual às seções abaixo da primeira nas demais páginas (Alocação etc.).
// Usado nas páginas de uma seção só (Lançamentos e Finanças), para que as listas longas entrem ao rolar, e não ao abrir a página.
function Revela({ children }) {
  const ref = useRef(null);
  const [vis, setVis] = useState(() => reduzMovimento());
  useEffect(() => {
    if (vis) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setVis(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setVis(true); io.disconnect(); } }, { threshold: 0, rootMargin: "0px 0px -6% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [vis]);
  return <div ref={ref} className={`n-revela${vis ? " is-vis" : ""}`}>{children}</div>;
}

// Valor (monetário ou porcentagem) com animação por caractere, igual ao do Poupei: cada caractere sobe com blur, em sequência.
// A chave usa a posição contada do fim + o caractere, então quando o valor muda só reanima o que mudou.
// Pontos e vírgulas levam também o texto na chave: reanimam junto sempre que o valor muda.
function Anim({ txt }) {
  if (typeof txt !== "string") return txt;
  const n = txt.length;
  return (
    <span aria-label={txt} role="text">
      {[...txt].map((c, i) => (
        <span key={c === "." || c === "," ? `${n - i}-${c}-${txt}` : `${n - i}-${c}`} className="n-ch" style={{ "--k": i }} aria-hidden="true">{c}</span>
      ))}
    </span>
  );
}

// Valor no meio de frases, títulos e balões: não quebra de linha entre os caracteres.
function V({ t }) {
  return <span className="n-val"><Anim txt={t} /></span>;
}

function BotaoLapis({ onClick, rotulo }) {
  return (
    <button type="button" className="n-edit" onClick={onClick} aria-label={rotulo} title={rotulo}>
      <IconeLapis />
    </button>
  );
}

function Corpo({ children }) { return <p className="n-corpo">{children}</p>; }

// Número grande em roxo, com o rótulo ao lado, como "84 Focus time" nas referências.
function Destaque({ valor, rotulo }) {
  return (
    <div className="n-destaque">
      <span className="n-grande"><Anim txt={valor} /></span>
      {rotulo && <span className="n-destaque-rot">{rotulo}</span>}
    </div>
  );
}

// Linha de lista: rótulo pequeno · ponto · texto · valor.
function Linha({ rot, texto, valor, cor, corPonto, largura }) {
  return (
    <div className="n-linha" style={largura ? { "--rot-w": largura } : undefined}>
      <span className="n-linha-rot">{rot}</span>
      <span className="n-ponto" style={corPonto || cor ? { background: corPonto || cor } : undefined} />
      <span className="n-linha-txt" style={cor ? { color: cor } : undefined}><Anim txt={texto} /></span>
      {valor != null && <span className="n-linha-val" style={cor ? { color: cor } : undefined}><Anim txt={valor} /></span>}
    </div>
  );
}

// Resumo na horizontal: rótulo em cima, valor embaixo (vira coluna em telas pequenas).
function Resumo({ itens }) {
  return (
    <div className="n-resumo">
      {itens.filter(Boolean).map(it => (
        <div className="n-resumo-item" key={it.rot}>
          <span className="n-resumo-rot">
            {it.ponto && <span className="n-ponto" style={{ background: it.ponto }} />}
            {it.rot}
          </span>
          <span className="n-resumo-val" style={it.cor ? { color: it.cor } : undefined}>
            <Anim txt={it.texto} />
            {it.pct && <span className="n-resumo-pct"><Anim txt={it.pct} /></span>}
          </span>
        </div>
      ))}
    </div>
  );
}

function ListaAnos({ linhas, limite = 6 }) {
  const [todos, setTodos] = useState(false);
  const vis = todos ? linhas : linhas.slice(0, limite);
  return (
    <>
      <div className="n-lista">{vis.map(l => <Linha key={l.rot} largura="56px" {...l} />)}</div>
      {linhas.length > limite && (
        <button type="button" className="n-mais" onClick={() => setTodos(t => !t)}>
          {todos ? "Ver menos" : `Ver todos (${linhas.length})`}
        </button>
      )}
    </>
  );
}

// Abas dos cards: chips em pílula, a ativa em roxo (mesmo visual de antes).
function AbasAtivos({ abas, valor, onChange, acao }) {
  return (
    <div className="apt-filtros" role="tablist" aria-label="Abas">
      {abas.map(a => (
        <button
          key={a.id}
          type="button"
          role="tab"
          aria-selected={valor === a.id}
          className={`apt-chip${valor === a.id ? " apt-chip-ativo" : ""}`}
          onClick={() => onChange(a.id)}
        >
          {a.titulo}
        </button>
      ))}
      {acao && (
        <button type="button" className="apt-chip" onClick={acao.onClick} title={acao.dica ?? acao.titulo}>
          {acao.titulo}
        </button>
      )}
    </div>
  );
}

/* ─────────────── Gráficos finos (SVG) ─────────────── */

let _gid = 0;
const PALETAS = {
  calma:  [["0%", "var(--n-g1)"], ["100%", "var(--n-g2)"]],
  alerta: [["0%", "var(--n-g1)"], ["38%", "var(--n-g2)"], ["68%", "var(--n-g3)"], ["100%", "var(--n-g4)"]],
};

function useLargura(ref) {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const medir = () => setW(el.clientWidth);
    medir();
    if (typeof ResizeObserver === "undefined") { window.addEventListener("resize", medir); return () => window.removeEventListener("resize", medir); }
    const ro = new ResizeObserver(medir);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

// Curva suave que não "estoura" entre os pontos (interpolação monótona).
function caminhoSuave(pts) {
  const n = pts.length;
  if (n < 2) return n ? `M${pts[0].x},${pts[0].y}` : "";
  const dx = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1].x - pts[i].x; m[i] = (pts[i + 1].y - pts[i].y) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${pts[i].x + h},${pts[i].y + t[i] * h} ${pts[i + 1].x - h},${pts[i + 1].y - t[i + 1] * h} ${pts[i + 1].x},${pts[i + 1].y}`;
  }
  return d;
}

// mostra todos os anos; só pula alguns se a tela for estreita demais para caberem
const mostraRotulo = (n, i, largura) => (n - 1 - i) % Math.max(1, Math.ceil(40 / Math.max(largura / n, 1))) === 0;

// Tooltips: com mouse seguem o ponteiro; no toque abrem ao tocar no item e só fecham ao tocar fora dele.
const ehMouse = e => e.pointerType === "mouse";

// Fecha ao tocar fora. Arrastar o dedo para rolar a página não conta como toque.
function useToqueFora(aberto, estaDentro, fechar) {
  const acoes = useRef(null);
  acoes.current = { estaDentro, fechar };
  useEffect(() => {
    if (!aberto) return;
    let inicio = null;
    const baixar = e => { inicio = { x: e.clientX, y: e.clientY }; };
    const soltar = e => {
      const foiToque = inicio && Math.hypot(e.clientX - inicio.x, e.clientY - inicio.y) < 10;
      inicio = null;
      if (foiToque && !acoes.current.estaDentro(e.target)) acoes.current.fechar();
    };
    const cancelar = () => { inicio = null; };
    document.addEventListener("pointerdown", baixar, true);
    document.addEventListener("pointerup", soltar, true);
    document.addEventListener("pointercancel", cancelar, true);
    return () => {
      document.removeEventListener("pointerdown", baixar, true);
      document.removeEventListener("pointerup", soltar, true);
      document.removeEventListener("pointercancel", cancelar, true);
    };
  }, [aberto]);
}

function DicaGrafico({ x, y, w, titulo, linhas, className = "" }) {
  return (
    <div className={`n-tip ${className}`} style={{ left: Math.min(Math.max(x, 70), Math.max(w - 70, 70)), top: Math.max(y - 10, 36) }}>
      <b>{titulo}</b>
      {linhas.filter(Boolean).map((l, i) => <span key={i} style={l.cor ? { color: l.cor } : undefined}>{l.texto ?? l}</span>)}
    </div>
  );
}

// dados: [{ rotulo, valor, extra? }] · destaque: { de, ate, rotulo } (índices, aceita fração)
function LinhaSuave({ dados, paleta = "calma", altura = 190, fmt = fmtBRL, extra, destaque, zero = false }) {
  const ref = useRef(null);
  const w = useLargura(ref);
  const id = useRef(`ng${++_gid}`).current;
  const [hov, setHov] = useState(null);
  useToqueFora(hov != null, el => !!ref.current?.contains(el), () => setHov(null));
  if (!dados?.length) return null;

  const ML = 12, MR = 12, MT = destaque ? 40 : 16, MB = 28, H = altura;
  const iw = Math.max(w - ML - MR, 1), ih = H - MT - MB, n = dados.length;
  const vals = dados.map(d => d.valor);
  let min = Math.min(...vals, ...(zero ? [0] : [])), max = Math.max(...vals, ...(zero ? [0] : []));
  if (max === min) { max += 1; min -= 1; }
  const pad = (max - min) * 0.14; min -= pad; max += pad;
  const X = i => ML + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const Y = v => MT + (1 - (v - min) / (max - min)) * ih;
  const pts = dados.map((d, i) => ({ x: X(i), y: Y(d.valor) }));
  const linha = caminhoSuave(pts);
  const base = MT + ih;
  const area = n > 1 ? `${linha} L${pts[n - 1].x},${base} L${pts[0].x},${base} Z` : "";
  const mover = e => {
    const r = ref.current.getBoundingClientRect();
    setHov(Math.min(n - 1, Math.max(0, Math.round(((e.clientX - r.left - ML) / iw) * (n - 1)))));
  };
  const ult = pts[n - 1];
  const cx = destaque ? (X(destaque.de) + X(destaque.ate)) / 2 : 0;

  return (
    <div ref={ref} className="n-grafico" style={{ height: H }} onPointerMove={e => ehMouse(e) && mover(e)} onClick={mover} onPointerLeave={e => ehMouse(e) && setHov(null)}>
      {w > 0 && (
        <svg width={w} height={H} role="img" aria-label="Gráfico">
          <defs>
            <linearGradient id={`${id}s`} gradientUnits="userSpaceOnUse" x1="0" y1={MT} x2="0" y2={base}>
              {PALETAS[paleta].map(([o, c]) => <stop key={o} offset={o} style={{ stopColor: c }} />)}
            </linearGradient>
            <linearGradient id={`${id}f`} gradientUnits="userSpaceOnUse" x1="0" y1={MT} x2="0" y2={base}>
              {PALETAS[paleta].map(([o, c]) => <stop key={o} offset={o} style={{ stopColor: c, stopOpacity: 0.34 - 0.3 * (parseFloat(o) / 100) }} />)}
            </linearGradient>
            {destaque && <clipPath id={`${id}c`}><rect x={X(destaque.de)} y="0" width={Math.max(X(destaque.ate) - X(destaque.de), 1)} height={H} /></clipPath>}
          </defs>

          {zero && min < 0 && max > 0 && <line x1={ML} x2={w - MR} y1={Y(0)} y2={Y(0)} stroke="var(--n-line)" strokeDasharray="3 5" />}
          {area && <path d={area} fill={`url(#${id}f)`} opacity={destaque ? 0.4 : 1} className="n-area" />}
          {area && destaque && <path d={area} fill={`url(#${id}f)`} clipPath={`url(#${id}c)`} className="n-area" />}
          {n > 1 && <path d={linha} pathLength="1" className="n-tracado" stroke={`url(#${id}s)`} />}

          {destaque && (
            <g>
              <path d={`M${X(destaque.de)},26 V20 H${X(destaque.ate)} V26`} className="n-colchete" />
              <text x={cx} y="11" textAnchor="middle" className="n-colchete-txt">{destaque.rotulo}</text>
            </g>
          )}

          {dados.map((d, i) => mostraRotulo(n, i, iw) && (
            <text key={i} className="n-eixo" x={X(i)} y={H - 7} textAnchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}>{d.rotulo}</text>
          ))}

          <circle cx={ult.x} cy={ult.y} r="9" className="n-fim n-fim-halo" style={{ fill: "var(--n-accent)", opacity: 0.16 }} />
          <circle cx={ult.x} cy={ult.y} r="4" className="n-fim" style={{ fill: "var(--n-ink)" }} />
          {hov != null && (
            <g pointerEvents="none">
              <line x1={pts[hov].x} x2={pts[hov].x} y1={MT} y2={base} stroke="var(--n-line)" />
              <circle cx={pts[hov].x} cy={pts[hov].y} r="5" style={{ fill: "var(--n-bg)", stroke: "var(--n-accent)", strokeWidth: 2 }} />
            </g>
          )}
        </svg>
      )}
      {hov != null && w > 0 && (
        <DicaGrafico x={pts[hov].x} y={pts[hov].y} w={w} titulo={<V t={fmt(dados[hov].valor)} />}
          linhas={[{ texto: dados[hov].rotulo }, extra?.(dados[hov], hov)]} />
      )}
    </div>
  );
}

// dados: [{ rotulo, base, topo }] · com `base` > 0 as barras são empilhadas (aportado + juros)
function Barras({ dados, altura = 180, fmt = fmtBRL, rotuloBase = "Aportado", rotuloTopo = "Juros" }) {
  const ref = useRef(null);
  const w = useLargura(ref);
  const id = useRef(`nb${++_gid}`).current;
  const [hov, setHov] = useState(null);
  useToqueFora(hov != null, el => !!ref.current?.contains(el), () => setHov(null));
  if (!dados?.length) return null;

  // Sem margens laterais: a primeira barra encosta na esquerda e a última na direita, alinhadas com o conteúdo.
  const MT = 14, MB = 28, H = altura;
  const iw = Math.max(w, 1), ih = H - MT - MB, n = dados.length;
  const max = Math.max(...dados.map(d => (d.base ?? 0) + d.topo), 1);
  const Y = v => MT + (1 - v / max) * ih;
  const bw = Math.min(28, Math.max((iw / n) * 0.56, 4));
  const passo = n > 1 ? (iw - bw) / (n - 1) : 0;
  const CX = i => (n === 1 ? iw / 2 : bw / 2 + passo * i);
  const mover = e => {
    const r = ref.current.getBoundingClientRect();
    const px = e.clientX - r.left;
    setHov(n === 1 ? 0 : Math.min(n - 1, Math.max(0, Math.round((px - bw / 2) / passo))));
  };

  return (
    <div ref={ref} className="n-grafico" style={{ height: H }} onPointerMove={e => ehMouse(e) && mover(e)} onClick={mover} onPointerLeave={e => ehMouse(e) && setHov(null)}>
      {w > 0 && (
        <svg width={w} height={H} role="img" aria-label="Gráfico de barras">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              {PALETAS.calma.map(([o, c]) => <stop key={o} offset={o} style={{ stopColor: c }} />)}
            </linearGradient>
          </defs>
          {dados.map((d, i) => {
            const x = CX(i) - bw / 2;
            const b = d.base ?? 0;
            const dim = hov != null && hov !== i ? 0.35 : 1;
            return (
              <g key={d.rotulo} opacity={dim} className="n-barra" style={{ animationDelay: `${Math.min(i, 10) * 40}ms` }}>
                {b > 0 && <rect x={x} y={Y(b)} width={bw} height={Math.max(base0(ih, b, max), 1)} rx="4" style={{ fill: "var(--n-faint)", opacity: 0.55 }} />}
                <path d={topoArredondado(x, Y(b + d.topo), bw, Math.max(base0(ih, d.topo, max) + (b > 0 ? 4 : 0), 2), 6, b > 0 ? 0 : 4)} fill={`url(#${id})`} />
              </g>
            );
          })}
          {dados.map((d, i) => mostraRotulo(n, i, iw) && (
            <text key={d.rotulo} className="n-eixo" x={i === 0 && n > 1 ? 0 : i === n - 1 && n > 1 ? iw : CX(i)} y={H - 7} textAnchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}>{d.rotulo}</text>
          ))}
        </svg>
      )}
      {hov != null && w > 0 && (
        <DicaGrafico x={CX(hov)} y={Y((dados[hov].base ?? 0) + dados[hov].topo)} w={w}
          titulo={<V t={fmt((dados[hov].base ?? 0) + dados[hov].topo)} />}
          linhas={[{ texto: dados[hov].rotulo },
            (dados[hov].base ?? 0) > 0 && { texto: <>{rotuloBase} <V t={fmt(dados[hov].base)} /></> },
            (dados[hov].base ?? 0) > 0 && { texto: <>{rotuloTopo} <span style={{ color: "var(--n-pos)" }}><V t={fmt(dados[hov].topo)} /></span></> }]} />
      )}
    </div>
  );
}
const base0 = (ih, v, max) => (v / max) * ih;

// Retângulo com as pontas de cima arredondadas (raio r) e, opcionalmente, as de baixo (raio rb).
// Raios limitados à metade da largura e à altura.
function topoArredondado(x, y, w, h, r, rb = 0) {
  const rr = Math.max(Math.min(r, w / 2, h / 2), 0);
  const rbb = Math.max(Math.min(rb, w / 2, h / 2), 0);
  return `M${x},${y + h - rbb} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h - rbb} Q${x + w},${y + h} ${x + w - rbb},${y + h} H${x + rbb} Q${x},${y + h} ${x},${y + h - rbb} Z`;
}

/* ─────────────── Página: Patrimônio ─────────────── */

function PaginaPatrimonio({ totais, evolucao, rentabilidade, onEditarEvolucao }) {
  const t = totais?.[0];
  if (!t) return null;
  const total = toFloat(t.total_patrimonio);
  const aportado = toFloat(t.total_aportado);
  const diff = toFloat(t.total_diferenca_patrimonio);
  const pctVar = aportado > 0 ? (diff / aportado) * 100 : 0;

  const ev = calcularEvolucaoComDiferenca(evolucao, total);
  const primeiro = ev[0], ultimo = ev[ev.length - 1];
  const anos = ev.length > 1 ? parseInt(ultimo.ano, 10) - parseInt(primeiro.ano, 10) : 0;
  const mediaAnual = anos > 0 ? (ultimo.valor - primeiro.valor) / anos : 0;
  const razao = primeiro?.valor > 0 ? ultimo.valor / primeiro.valor : 0;
  let iMelhor = -1;
  ev.forEach((r, i) => { if (i > 0 && (iMelhor < 0 || r.diferenca > ev[iMelhor].diferenca)) iMelhor = i; });
  const melhor = iMelhor > 0 ? ev[iMelhor] : null;

  const totalUSD = toFloat(t.total_patrimonio_usd);
  const taxa = toFloat(t.taxa_dolar);
  const aportadoUSD = toFloat(t.aportado_dolarizado_usd);
  const aportadoBrasilUSD = toFloat(t.aportado_brasil_usd);
  const rentUSD = toFloat(t.total_dolarizado_usd) - aportadoUSD;
  const pctUSD = aportadoUSD > 0 ? (rentUSD / aportadoUSD) * 100 : 0;

  const proj = calcularProjecao(totais, rentabilidade, evolucao);
  const hoje = new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });

  const frase1 =
    aportado <= 0 ? "Cadastre seus ativos na aba Lançamentos para visualizar a análise do patrimônio."
    : diff > 0 ? <>Sobre um capital aportado de <b><V t={fmtBRL(aportado)} /></b>, o patrimônio acumula um ganho de <b><V t={fmtBRL(diff)} /></b>, equivalente a uma valorização de <V t={`${num1(pctVar)}%`} />.</>
    : diff < 0 ? <>Sobre um capital aportado de <b><V t={fmtBRL(aportado)} /></b>, o patrimônio registra uma perda de <b><V t={fmtBRL(Math.abs(diff))} /></b>, equivalente a uma desvalorização de <V t={`${num1(Math.abs(pctVar))}%`} />.</>
    : <>O patrimônio atual é igual ao capital aportado de <b><V t={fmtBRL(aportado)} /></b>.</>;

  return (
    <Deck>
      <Slide rotulo={`Posição em ${hoje}`} titulo="Patrimônio total">
        <Destaque valor={fmtBRL(total)} />
        <Corpo>{frase1}</Corpo>
        <Resumo itens={[
          { rot: "Aportado", texto: fmtBRL(aportado) },
          { rot: diff < 0 ? "Perda" : "Ganho", texto: sBRL0(diff), pct: sPct(pctVar), cor: corN(diff) },
          totalUSD > 0 && { rot: "Em dólar", texto: fmtUSDbr(totalUSD) },
        ]} />
      </Slide>

      {ev.length > 1 && (
        <Slide rotulo="Evolução" acao={onEditarEvolucao && <BotaoLapis onClick={onEditarEvolucao} rotulo="Editar evolução do patrimônio" />}
          titulo={mediaAnual >= 0 ? <>Crescimento médio de <V t={fmtBRL(mediaAnual)} /> por ano</> : <>Redução média de <V t={fmtBRL(Math.abs(mediaAnual))} /> por ano</>}>
          <Corpo>
            O patrimônio passou de <b><V t={fmtBRL(primeiro.valor)} /></b> em {primeiro.ano} para <b><V t={fmtBRL(ultimo.valor)} /></b> atualmente
            {razao >= 1.2 ? <>, o equivalente a {num1(razao)} vezes o valor inicial</> : null}.
            {melhor && melhor.diferenca > 0 ? <> O maior crescimento anual ocorreu em {melhor.ano}: <V t={sBRL0(melhor.diferenca)} />.</> : null}
          </Corpo>
          <LinhaSuave
            dados={ev.map(r => ({ rotulo: r.ano, valor: r.valor, diff: r.diferenca }))}
            extra={(d, i) => (i > 0 ? { texto: <><span style={{ color: corN(d.diff) }}><V t={sBRL0(d.diff)} /></span> no ano</> } : null)}
          />
        </Slide>
      )}

      {totalUSD > 0 && (
        <Slide rotulo="Em dólar" titulo={<>Patrimônio equivalente a <V t={fmtUSDbr(totalUSD)} /></>}>
          <Corpo>
            Conversão com o dólar a <b><V t={fmtBRL(taxa)} /></b>.
            {aportadoUSD > 0 ? <> Em stocks e REITs, o resultado em dólar, sem o efeito do câmbio, é de <b><V t={`${sinalCompleto(rentUSD)}${fmtUSDbr(Math.abs(rentUSD))}`} /></b> (<V t={sPct(pctUSD)} />).</> : null}
          </Corpo>
          <Resumo itens={[
            aportadoBrasilUSD > 0 && { rot: "Investido no Brasil", texto: fmtUSDbr(aportadoBrasilUSD) },
            aportadoUSD > 0 && { rot: "Investido no exterior", texto: fmtUSDbr(aportadoUSD) },
            aportadoUSD > 0 && { rot: "Resultado", texto: `${sinalCompleto(rentUSD)}${fmtUSDbr(Math.abs(rentUSD))}`, pct: sPct(pctUSD), cor: corN(rentUSD) },
          ]} />
        </Slide>
      )}

      <Slide rotulo="Projeção"
        titulo={proj ? <>Patrimônio projetado para {proj.ano}: <V t={fmtBRL(proj.final)} /></> : "Projeção patrimonial"}>
        {proj ? (
          <>
            <Corpo>
              A estimativa considera aportes médios de <b><V t={fmtBRL(proj.aporteAnual)} /></b> por ano e rentabilidade média anual de <b><V t={`${num1(proj.taxaPct, 2)}%`} /></b>.
              {" "}Do total projetado, cerca de <b><V t={fmtBRL(proj.aportado)} /></b> correspondem a aportes e <b><V t={fmtBRL(proj.juros)} /></b> (<V t={`${num1(proj.pctJuros, 0)}%`} />) a juros. Os valores são estimativas, sem garantia de resultado.
            </Corpo>
            <Barras dados={proj.dados} />
          </>
        ) : (
          <Corpo>Para gerar a projeção dos próximos {ANOS_PROJECAO} anos, cadastre a rentabilidade de pelo menos dois anos na aba Retornos.</Corpo>
        )}
      </Slide>
    </Deck>
  );
}

/* ─────────────── Página: Alocação ─────────────── */

// Mapa de blocos em grade: linhas e colunas sempre alinhadas (sem "dentes"), com a área de cada bloco
// seguindo o peso da classe no patrimônio. A altura de cada linha vem da soma das classes dela e a largura de
// cada coluna da soma (ponderada) das classes que ficam nela. O último bloco de uma linha incompleta ocupa as colunas que sobram.
// Tamanho mínimo de cada bloco (já contando o respiro entre eles) para sempre caber nome, % e meta.
const MAPA_MIN_W = 112, MAPA_MIN_H = 118;

function calcTreemap(itens, W, baseH) {
  const lista = itens.filter(c => c.valor > 0).sort((x, y) => y.valor - x.valor);
  if (!lista.length || W <= 0) return { blocos: [], altura: baseH };
  const n = lista.length;
  const total = lista.reduce((t, c) => t + c.valor, 0);

  // número de colunas: 3 em telas largas e 2 em estreitas, preferindo o que fecha todas as linhas; reduz se o bloco ficar estreito demais
  const pref = (W >= 560 ? [3, 2, 1] : [2, 1]).filter(c => c <= n);
  const ordem = [...pref.filter(c => c > 1 && n % c === 0), ...pref.filter(c => c > 1 && n % c !== 0), 1];
  let cols = 1, fr = [1];
  for (const c of ordem) {
    const cheias = Math.floor(n / c);
    if (!cheias) continue;
    const soma = Array(c).fill(0);
    let tot = 0;
    for (let r = 0; r < cheias; r++) for (let k = 0; k < c; k++) { soma[k] += lista[r * c + k].valor; tot += lista[r * c + k].valor; }
    const f = soma.map(v => v / tot);
    if (c === 1 || f.every(x => x * W >= MAPA_MIN_W)) { cols = c; fr = f; break; }
  }

  const blocos = [];
  let y = 0;
  for (let r = 0; r * cols < n; r++) {
    const linha = lista.slice(r * cols, (r + 1) * cols);
    const h = Math.max((linha.reduce((t, c) => t + c.valor, 0) / total) * baseH, MAPA_MIN_H);
    let x = 0;
    linha.forEach((c, k) => {
      const span = k === linha.length - 1 ? fr.slice(k).reduce((t, v) => t + v, 0) : fr[k];
      blocos.push({ c, x, y, w: span * W, h });
      x += span * W;
    });
    y += h;
  }
  return { blocos, altura: y };
}

function Distribuicao({ itens }) {
  const ref = useRef(null);
  const w = useLargura(ref);
  const [dica, setDica] = useState(null);
  useToqueFora(dica != null, el => !!ref.current?.contains(el) && !!el.closest(".n-mapa-cel"), () => setDica(null));
  const { blocos, altura: H } = w > 0 ? calcTreemap(itens, w, w < 560 ? 440 : 400) : { blocos: [], altura: 400 };
  const mover = (e, c, lado, topo) => {
    const r = ref.current.getBoundingClientRect();
    setDica({ c, lado, topo, x: e.clientX - r.left, y: e.clientY - r.top });
  };
  const dc = dica?.c;
  const desvio = dc && dc.ideal > 0 ? dc.pct - dc.ideal : null;
  return (
    <div ref={ref} className="n-mapa" style={{ height: H, "--mw": `${w}px`, "--mh": `${H}px`, "--tip-topo": `${(dica?.topo ?? 0) + 5}px` }} onPointerLeave={e => ehMouse(e) && setDica(null)}>
      {w > 0 && blocos.map((b, idx) => {
        const c = b.c;
        const sub = c.ideal > 0 ? `meta ${num1(c.ideal, 0)}%` : "";
        // lado do bloco no mapa (usado nas telas pequenas); largura total ou coluna do meio fica no centro
        const naEsquerda = b.x < 1, naDireita = b.x + b.w > w - 1;
        const lado = naEsquerda === naDireita ? "centro" : naEsquerda ? "esq" : "dir";
        return (
          <div key={c.sufixo} className="n-mapa-cel" style={{ left: b.x, top: b.y, width: b.w, height: b.h, animationDelay: `${Math.min(idx, 10) * 40}ms` }}
            onPointerEnter={e => ehMouse(e) && mover(e, c, lado, b.y)} onPointerMove={e => ehMouse(e) && mover(e, c, lado, b.y)} onClick={e => mover(e, c, lado, b.y)}>
            <div className="n-mapa-bloco" style={{ "--bx": `${b.x + 5}px`, "--by": `${b.y + 5}px` }}>
              <span className="n-mapa-nome">{c.titulo}</span>
              <span className="n-mapa-pct"><Anim txt={`${num1(c.pct)}%`} /></span>
              {sub && <span className="n-mapa-sub">{sub}</span>}
            </div>
          </div>
        );
      })}
      {dica && w > 0 && (
        <DicaGrafico className={`n-tip-mapa n-tip-${dica.lado}`} x={dica.x} y={dica.y} w={w} titulo={<V t={fmtBRL(dc.valor)} />}
          linhas={[
            { texto: dc.titulo },
            { texto: `${num1(dc.pct)}% do patrimônio` },
            dc.ideal > 0 && { texto: `Meta ${num1(dc.ideal, 0)}%` },
            desvio != null && Math.abs(desvio) >= 0.05 && { texto: <><span style={{ color: desvio > 0 ? "var(--n-pos)" : "var(--n-neg)" }}><V t={`${desvio > 0 ? "+" : "−"}${num1(Math.abs(desvio))}%`} /></span> em relação à meta</> },
          ]} />
      )}
    </div>
  );
}

function SlideMaiores({ ativos, totalPatrimonio, ...resto }) {
  const [filtro, setFiltro] = useState("todos");
  const [verTodos, setVerTodos] = useState(false);
  const todos = ativos.filter(a => a.total_atual > 0).sort((a, b) => b.total_atual - a.total_atual);
  const presentes = CLASSES_ATIVOS.filter(c => todos.some(a => a.classe === c.classe));
  const filtrados = filtro === "todos" ? todos : todos.filter(a => a.classe === filtro);
  const baseTotal = filtro === "todos" ? totalPatrimonio : filtrados.reduce((s, a) => s + a.total_atual, 0);
  const pctBase = a => (baseTotal > 0 ? (a.total_atual / baseTotal) * 100 : 0);
  const k = Math.min(3, todos.length);
  const pctTop = todos.slice(0, k).reduce((s, a) => s + a.total_atual, 0) / totalPatrimonio * 100;
  const LIMITE = 8;
  const vis = verTodos ? filtrados : filtrados.slice(0, LIMITE);

  return (
    <Slide rotulo="Maiores posições" {...resto}
      titulo={k > 1 ? <>As {k} maiores posições representam <V t={`${num1(pctTop, 0)}%`} /> do patrimônio</> : <>Maior posição: {String(todos[0].ticker).toUpperCase()}</>}>
      <Corpo>
        <b>{String(todos[0].ticker).toUpperCase()}</b> é a maior posição, com <V t={`${num1((todos[0].total_atual / totalPatrimonio) * 100)}%`} /> do patrimônio.
        {todos.length > 1 ? <> Em seguida: <b>{String(todos[1].ticker).toUpperCase()}</b>{todos[2] ? <> e <b>{String(todos[2].ticker).toUpperCase()}</b></> : null}.</> : null}
      </Corpo>
      <AbasAtivos abas={[{ id: "todos", titulo: "Todos" }, ...presentes.map(c => ({ id: c.classe, titulo: c.titulo }))]} valor={filtro}
        onChange={f => { setFiltro(f); setVerTodos(false); }} />
      <div className="n-ranking">
        {vis.map((a, i) => (
          <div className="n-rank-item" key={a.ticker}>
            <LogoAtivo ticker={a.ticker} size={30} />
            <div className="n-rank-meio">
              <div className="n-rank-topo">
                <span className="n-rank-nome">
                  <span className="n-ativo-tk">{String(a.ticker).toUpperCase()}</span>
                  <span className="n-ativo-sub">{a.nome}</span>
                </span>
                <span className="n-rank-nums">
                  <span className="n-dist-pct"><Anim txt={`${num1(pctBase(a))}%`} /></span>
                  <span className="n-rank-valor"><Anim txt={fmtAuto(a.total_atual)} /></span>
                </span>
              </div>
              <div className="n-trilho n-trilho-fino"><span className="n-trilho-fill" style={{ width: `${Math.min(Math.max(pctBase(a), 0.5), 100)}%`, animationDelay: `${Math.min(i, 10) * 40}ms` }} /></div>
            </div>
          </div>
        ))}
      </div>
      {filtrados.length > LIMITE && (
        <button type="button" className="n-mais" onClick={() => setVerTodos(v => !v)}>{verTodos ? "Ver menos" : `Ver todos (${filtrados.length})`}</button>
      )}
    </Slide>
  );
}

/* ─────────────── Simulador de aporte ─────────────── */

// Classes compradas em cotas inteiras (bitcoin aceita fração).
const CLASSES_COTA_INTEIRA = ["stock", "reit", "acao", "fii"];

// Reparte o aporte sem vender nada: sobe primeiro quem está mais abaixo da meta,
// até igualar a proporção atual/meta dos demais ("enchimento por nível").
function distribuirPorNivel(itens, aporte) {
  const r = {};
  itens.forEach(i => { r[i.id] = 0; });
  const ord = itens.filter(i => i.meta > 0).sort((x, y) => x.atual / x.meta - y.atual / y.meta);
  if (!ord.length || !(aporte > 0)) return r;
  let somaAtual = 0, somaMeta = 0;
  for (let k = 0; k < ord.length; k++) {
    somaAtual += ord[k].atual;
    somaMeta += ord[k].meta;
    const nivel = (aporte + somaAtual) / somaMeta;
    const prox = ord[k + 1];
    if (!prox || nivel <= prox.atual / prox.meta) {
      ord.slice(0, k + 1).forEach(i => { r[i.id] = Math.max(nivel * i.meta - i.atual, 0); });
      break;
    }
  }
  return r;
}

// 1º nível: entre as classes (metas de alocação). 2º nível: entre os ativos da classe (% meta de cada ativo).
function simularAporteBase({ aporte, ativos, t, a, inteiras, permitidos }) {
  const taxa = toFloat(t.taxa_dolar) || 1;
  const totalP = toFloat(t.total_patrimonio);
  const reserva = Math.max(totalP - toFloat(t.total_investimentos), 0);

  const compraveis = {};
  CLASSES_ATIVOS.forEach(({ classe }) => {
    compraveis[classe] = ativos
      .filter(x => x.classe === classe && x.cotacao > 0 && (!permitidos || permitidos.has(x.ticker)))
      .map(x => ({ ...x, preco: x.cotacao * (ehClasseEmDolar(classe) ? taxa : 1) }));
  });

  const classes = ALOCACAO_CLASSES.map(c => {
    const classe = CLASSES_ATIVOS.find(x => x.sufixo === c.sufixo)?.classe ?? "reserva";
    const ehReserva = c.sufixo === "reservas";
    return {
      ...c, classe,
      meta: toFloat(a[`alocacao_ideal_${c.sufixo}`]),
      atual: ehReserva ? reserva : toFloat(t[`total_${c.sufixo}`]),
      pode: ehReserva ? (!permitidos || permitidos.has("Reserva")) : compraveis[classe].length > 0,
    };
  });
  const ignoradas = permitidos ? [] : classes.filter(c => c.meta > 0 && !c.pode);
  const porClasse = distribuirPorNivel(
    classes.filter(c => c.pode).map(c => ({ id: c.sufixo, meta: c.meta, atual: c.atual })), aporte);

  const linhas = [];
  classes.forEach(c => {
    const valorClasse = porClasse[c.sufixo] ?? 0;
    if (c.sufixo === "reservas") {
      if (valorClasse > 0.005) linhas.push({ reserva: true, ticker: "Reserva", sufixo: c.sufixo, nomeClasse: "Reserva", alvo: valorClasse, valor: valorClasse });
      return;
    }
    const lista = compraveis[c.classe];
    const temMeta = lista.some(x => x.porcentagem_meta > 0);
    const dist = distribuirPorNivel(
      lista.map(x => ({ id: x.ticker, meta: temMeta ? x.porcentagem_meta : 1, atual: x.total_atual })), valorClasse);
    lista.forEach(x => {
      const alvo = dist[x.ticker] ?? 0;
      if (alvo <= 0.005) return;
      linhas.push({
        reserva: false, ticker: x.ticker, sufixo: c.sufixo, nomeClasse: c.titulo, preco: x.preco, alvo,
        inteiro: inteiras && CLASSES_COTA_INTEIRA.includes(c.classe),
      });
    });
  });

  // Converte o valor-alvo de cada ativo em quantidade.
  linhas.forEach(l => {
    if (l.reserva) return;
    if (l.inteiro) { l.qtd = Math.floor(l.alvo / l.preco + 1e-9); l.valor = l.qtd * l.preco; }
    else { l.qtd = l.alvo / l.preco; l.valor = l.alvo; }
  });

  // Cotas inteiras: usa a sobra do arredondamento comprando mais uma cota onde a defasagem ainda é grande.
  if (inteiras) {
    let livre = aporte - linhas.reduce((s, l) => s + l.valor, 0);
    for (;;) {
      const cand = linhas
        .filter(l => l.inteiro && l.preco <= livre + 1e-9 && l.alvo - l.valor >= l.preco * 0.5)
        .sort((x, y) => (y.alvo - y.valor) / y.preco - (x.alvo - x.valor) / x.preco)[0];
      if (!cand) break;
      cand.qtd += 1; cand.valor += cand.preco; livre -= cand.preco;
    }
  }

  const final = linhas.filter(l => l.valor > 0.005).sort((x, y) => y.valor - x.valor);
  const distribuido = final.reduce((s, l) => s + l.valor, 0);
  const sobra = Math.max(aporte - distribuido, 0);

  const totalDepois = totalP + distribuido;
  const depois = classes.filter(c => c.meta > 0 || c.atual > 0).map(c => {
    const add = final.filter(l => l.sufixo === c.sufixo).reduce((s, l) => s + l.valor, 0);
    return {
      titulo: c.titulo, meta: c.meta,
      antes: totalP > 0 ? (c.atual / totalP) * 100 : 0,
      depois: totalDepois > 0 ? ((c.atual + add) / totalDepois) * 100 : 0,
    };
  });

  return { linhas: final, distribuido, sobra, depois, ignoradas };
}

// Quantidade máxima de ativos por faixa de aporte: até R$ 1.000 → 1, até R$ 2.000 → 2, ... a partir de R$ 4.001 → 5.
function maxAtivosAporte(aporte) {
  return Math.min(5, Math.max(1, Math.ceil(aporte / 1000 - 1e-9)));
}

// Mostra só os ativos mais relevantes: escolhe os que mais recebem e refaz a conta só com eles,
// para o aporte inteiro caber nesses ativos.
function simularAporte(args) {
  const max = maxAtivosAporte(args.aporte);
  const r = simularAporteBase({ ...args, permitidos: null });
  if (r.linhas.length <= max) return r;
  const permitidos = new Set(r.linhas.slice(0, max).map(l => l.ticker));
  const r2 = simularAporteBase({ ...args, permitidos });
  return { ...r2, ignoradas: r.ignoradas, limitado: max };
}

function SlideSimulador({ ativos, totais, alocacao, ...resto }) {
  const [txt, setTxt] = useState(() => {
    try { return localStorage.getItem(SIMULADOR_VALOR_KEY) ?? ""; } catch { return ""; }
  });
  useEffect(() => {
    try { localStorage.setItem(SIMULADOR_VALOR_KEY, txt); } catch { /* sem espaço/permissão */ }
  }, [txt]);
  const inteiras = true; // ações, FIIs, stocks e REITs sempre em cotas inteiras
  const t = totais?.[0], a = alocacao?.[0];
  const aporte = parseBRLInput(txt);
  const temMeta = !!a && ALOCACAO_CLASSES.some(c => toFloat(a[`alocacao_ideal_${c.sufixo}`]) > 0);
  const sim = useMemo(
    () => (t && a && temMeta && aporte > 0 ? simularAporte({ aporte, ativos, t, a, inteiras }) : null),
    [aporte, ativos, t, a, temMeta, inteiras]);

  const titulo = sim && sim.linhas.length
    ? <>Aporte de <V t={fmtBRL(aporte)} /> em {plural(sim.linhas.length, "ativo", "ativos")}</>
    : "Quanto você vai aportar?";

  return (
    <Slide rotulo="Simulador de aporte" titulo={titulo} {...resto}>
      <Corpo>
        Digite o valor e veja em quais ativos colocar cada parte para se aproximar das suas metas, sem precisar vender nada.
      </Corpo>

      <label className="n-sim-campo">
        <span className="n-sim-moeda">R$</span>
        <input
          className="n-sim-input"
          type="text"
          inputMode="numeric"
          placeholder="0,00"
          aria-label="Valor do aporte em reais"
          value={txt}
          onChange={e => setTxt(formatarBRLInput(e.target.value))}
        />
      </label>

      {!temMeta && (
        <Corpo>Defina as metas de alocação no ícone de edição da seção Distribuição para o simulador saber onde aportar.</Corpo>
      )}

      {temMeta && aporte > 0 && sim && sim.linhas.length === 0 && (
        <Corpo>Esse valor não é suficiente para comprar uma cota inteira dos ativos mais defasados. Aumente o valor do aporte.</Corpo>
      )}

      {sim && sim.linhas.length > 0 && (
        <>
          <Resumo itens={[
            { rot: "Distribuído", texto: fmtBRL(sim.distribuido) },
            sim.sobra > 0.005 && { rot: "Sobra", texto: fmtBRL(sim.sobra) },
          ]} />

          <div className="n-lista n-sim-ativos">
            {sim.linhas.map(l => (
              <div className="n-ativo n-ativo-estatico" key={l.ticker}>
                <LogoAtivo ticker={l.ticker} size={32} />
                <div className="n-ativo-nome">
                  <span className="n-ativo-tk">{l.reserva ? "Reserva" : String(l.ticker).toUpperCase()}</span>
                  <span className="n-ativo-sub">{l.nomeClasse}</span>
                </div>
                <div className="n-ativo-nums">
                  <span className="n-ativo-val"><Anim txt={fmtBRL(l.valor)} /></span>
                  {!l.reserva && (
                    <span className="n-ativo-sub">
                      {l.inteiro ? l.qtd : fmtNumero(l.qtd, 6)} × {fmtBRL(l.preco)}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {sim.limitado && (
            <p className="n-sim-nota">Aporte concentrado {sim.limitado === 1 ? "no ativo que mais precisa dele" : `nos ${sim.limitado} ativos que mais precisam dele`}.</p>
          )}
          {sim.sobra > 0.005 && inteiras && (
            <p className="n-sim-nota">Sobra de <V t={fmtBRL(sim.sobra)} />: não compra mais uma cota inteira.</p>
          )}
          {sim.ignoradas.length > 0 && (
            <p className="n-sim-nota">Sem ativos com cotação em {sim.ignoradas.map(c => c.titulo).join(", ")}: metas ignoradas.</p>
          )}

          <h3 className="n-sim-titulo">Alocação depois do aporte</h3>
          <div className="n-sim-tabela">
            {(() => {
              const escala = Math.max(1, ...sim.depois.map(x => Math.max(x.depois, x.meta))) * 1.05;
              return sim.depois.map(c => (
                <div className="n-sim-lin" key={c.titulo}>
                  <span className="n-sim-lin-nome">
                    {c.titulo}
                    <span className="n-sim-lin-meta">{c.meta > 0 ? `meta ${num1(c.meta, 0)}%` : "sem meta"}</span>
                  </span>
                  <span className="n-sim-lin-pct">
                    <Anim txt={`${num1(c.depois)}%`} />
                    <span className="n-sim-lin-antes">antes {num1(c.antes)}%</span>
                  </span>
                  <div className="n-trilho n-sim-trilho" aria-hidden="true">
                    <div className="n-trilho-fill" style={{ width: `${(c.depois / escala) * 100}%` }} />
                    {c.meta > 0 && <span className="n-trilho-meta" style={{ left: `calc(${(c.meta / escala) * 100}% - 1px)` }} />}
                  </div>
                </div>
              ));
            })()}
          </div>
        </>
      )}
    </Slide>
  );
}

function PaginaAlocacao({ ativos, totais, alocacao, onEditarMetas }) {
  const t = totais?.[0], a = alocacao?.[0];
  if (!t || !a) return null;
  const totalP = toFloat(t.total_patrimonio);

  const classes = ALOCACAO_CLASSES.map(c => {
    const pct = toFloat(a[`alocacao_atual_${c.sufixo}`]);
    return { ...c, pct, ideal: toFloat(a[`alocacao_ideal_${c.sufixo}`]), valor: (pct / 100) * totalP };
  }).sort((x, y) => y.pct - x.pct);
  const topo = classes[0];
  const comMeta = classes.filter(c => c.ideal > 0);
  const desvio = [...comMeta].sort((x, y) => Math.abs(y.pct - y.ideal) - Math.abs(x.pct - x.ideal))[0];
  const dd = desvio ? desvio.pct - desvio.ideal : 0;

  const pctBr = toFloat(a.alocacao_atual_acoes) + toFloat(a.alocacao_atual_fiis) + toFloat(a.alocacao_atual_reservas);
  const pctEx = toFloat(a.alocacao_atual_stocks) + toFloat(a.alocacao_atual_reits) + toFloat(a.alocacao_atual_bitcoins);
  const intBr = Math.round(pctBr);

  const temPatrimonio = totalP > 0;
  const comPosicao = ativos.some(x => x.total_atual > 0);

  return (
    <Deck>
      <Slide rotulo="Distribuição" acao={onEditarMetas && <BotaoLapis onClick={onEditarMetas} rotulo="Editar metas de alocação" />}
        titulo={temPatrimonio ? <>Maior concentração: {topo.titulo}, com <V t={`${Math.round(topo.pct)}%`} /></> : "Nenhum patrimônio para distribuir"}>
        <Corpo>
          {!temPatrimonio ? "Cadastre seus ativos na aba Lançamentos para visualizar a distribuição do patrimônio."
            : !desvio ? "Defina metas de alocação no ícone de edição para acompanhar o desvio de cada classe."
            : Math.abs(dd) < 1 ? "Todas as classes com meta definida apresentam desvio inferior a 1%."
            : <>O maior desvio está em <b>{desvio.titulo}</b>: <V t={`${num1(Math.abs(dd))}%`} /> {dd > 0 ? "acima" : "abaixo"} da meta de <V t={`${num1(desvio.ideal, 0)}%`} />.</>}
        </Corpo>
        {temPatrimonio && <Distribuicao itens={classes} />}
      </Slide>

      {temPatrimonio && (
        <Slide rotulo="Brasil e exterior"
          titulo={<><V t={`${intBr}%`} /> no Brasil e <V t={`${100 - intBr}%`} /> no exterior</>}>
          <Corpo>
            No Brasil, <b><V t={fmtBRL((pctBr / 100) * totalP)} /></b> em ações, FIIs e reserva. No exterior, <b><V t={fmtBRL((pctEx / 100) * totalP)} /></b> em stocks, REITs e bitcoins.
          </Corpo>
          <div className="n-bar2" aria-hidden="true">
            {pctBr > 0 && <span style={{ flex: `${pctBr} 1 0`, background: "var(--n-g1)" }} />}
            {pctEx > 0 && <span style={{ flex: `${pctEx} 1 0`, background: "var(--n-g2)" }} />}
          </div>
          <Resumo itens={[
            { rot: "Brasil", texto: fmtBRL((pctBr / 100) * totalP), pct: `${num1(pctBr)}%`, ponto: "var(--n-g1)" },
            { rot: "Exterior", texto: fmtBRL((pctEx / 100) * totalP), pct: `${num1(pctEx)}%`, ponto: "var(--n-g2)" },
          ]} />
        </Slide>
      )}

      {comPosicao && temPatrimonio && <SlideMaiores ativos={ativos} totalPatrimonio={totalP} />}

      {ativos.length > 0 && <SlideSimulador ativos={ativos} totais={totais} alocacao={alocacao} />}
    </Deck>
  );
}

/* ─────────────── Página: Ativos ─────────────── */

function LinhaAtivo({ ativo, onAbrir, destaque }) {
  const pct = toFloat(ativo.variacao_percentual);
  const vt = toFloat(ativo.variacao_total);
  return (
    <button type="button" id={`ativo-${ativo.ticker}`} className={`n-ativo${destaque ? " is-destaque" : ""}`} onClick={() => onAbrir(ativo)}
      aria-label={`Ver detalhes de ${String(ativo.ticker).toUpperCase()}`}>
      <LogoAtivo ticker={ativo.ticker} size={60} />
      <div className="n-ativo-nome">
        <span className="n-ativo-tk">{String(ativo.ticker).toUpperCase()}</span>
        <span className="n-ativo-sub">{ativo.nome}</span>
      </div>
      <div className="n-ativo-nums">
        <span className="n-ativo-val">{toFloat(ativo.total_atual) > 0 ? <Anim txt={fmtAuto(ativo.total_atual)} /> : "Sem posição"}</span>
        {toFloat(ativo.total_investido) > 0 && <span className="n-ativo-sub" style={{ color: corN(vt) }}><Anim txt={sPct(pct)} /></span>}
      </div>
    </button>
  );
}

function SlideReserva({ reservas, alocacao, totais, ...resto }) {
  const atual = toFloat(reservas?.[0]?.reserva_atual);
  const pctIdeal = toFloat(alocacao?.[0]?.alocacao_ideal_reservas);
  const ideal = (toFloat(totais?.[0]?.total_patrimonio) * pctIdeal) / 100;
  const d = atual - ideal;
  return (
    <Slide rotulo="Reserva" titulo={<>Saldo da reserva: <V t={fmtBRL(atual)} /></>} {...resto}>
      <Corpo>
        {ideal <= 0 ? "Defina uma meta para a reserva na aba Alocação para acompanhar sua evolução."
          : d > 0 ? <>O saldo supera em <b><V t={fmtBRL(d)} /></b> a meta de <V t={fmtBRL(ideal)} /> ({num1(pctIdeal, 0)}% do patrimônio).</>
          : d < 0 ? <>Faltam <b><V t={fmtBRL(Math.abs(d))} /></b> para a meta de <V t={fmtBRL(ideal)} /> ({num1(pctIdeal, 0)}% do patrimônio).</>
          : "A reserva está exatamente na meta."}
      </Corpo>
      <Resumo itens={[
        { rot: "Atual", texto: fmtBRL(atual) },
        { rot: "Meta", texto: fmtBRL(ideal), pct: `${num1(pctIdeal)}%` },
        ideal > 0 && { rot: d >= 0 ? "Excedente" : "Falta", texto: sBRL0(d), cor: corN(d) },
      ]} />
    </Slide>
  );
}

function PaginaAtivos({ aba, onAba, ativos, totais, alocacao, reservas, searchCmd, scrollRef }) {
  const [aberto, setAberto] = useState(null);
  const [destaque, setDestaque] = useState(null);
  const classeInfo = CLASSES_ATIVOS.find(c => c.classe === aba) ?? null;

  const selecionado = searchCmd?.ticker, versao = searchCmd?.v;
  useEffect(() => {
    if (!selecionado || !versao) return;
    const pertence = (ativos ?? []).some(a => String(a.ticker) === selecionado && String(a.classe).toLowerCase().trim() === aba);
    if (!pertence) { setDestaque(null); return; }
    setDestaque(selecionado);
    const t = setTimeout(() => {
      const el = document.getElementById(`ativo-${selecionado}`), cont = scrollRef?.current;
      if (el && cont) cont.scrollTo({ top: cont.scrollTop + el.getBoundingClientRect().top - cont.getBoundingClientRect().top - 130, behavior: "smooth" });
    }, 80);
    return () => clearTimeout(t);
  }, [versao]);

  useEffect(() => {
    if (!destaque) return;
    const fora = e => { if (!e.target.closest?.(`#ativo-${destaque}`)) setDestaque(null); };
    document.addEventListener("pointerdown", fora);
    return () => document.removeEventListener("pointerdown", fora);
  }, [destaque]);

  const abas = <AbasAtivos abas={ABAS_ATIVOS} valor={aba} onChange={onAba} />;
  const t = totais?.[0];
  if (!t) return null;

  if (!classeInfo) {
    return (
      <>
        <div className="n-col n-abas-topo">{abas}</div>
        <Deck key="reserva"><SlideReserva reservas={reservas} alocacao={alocacao} totais={totais} /></Deck>
      </>
    );
  }

  const { titulo, sufixo, classe } = classeInfo;
  const total = toFloat(t[`total_${sufixo}`]);
  const aportado = toFloat(t[`total_aportado_${sufixo}`]);
  const diff = toFloat(t[`diferenca_${sufixo}`]);
  const pctVar = aportado > 0 ? (diff / aportado) * 100 : 0;
  const pctPatr = toFloat(alocacao?.[0]?.[`alocacao_atual_${sufixo}`]);
  const meta = toFloat(alocacao?.[0]?.[`alocacao_ideal_${sufixo}`]);
  const lista = (ativos ?? []).filter(a => String(a.classe).toLowerCase().trim() === classe)
    .sort((x, y) => String(x.ticker).localeCompare(String(y.ticker), "pt-BR", { sensitivity: "base" }));
  const comPosicao = lista.filter(a => toFloat(a.total_atual) > 0);
  const rende = [...comPosicao].filter(a => toFloat(a.total_investido) > 0).sort((x, y) => toFloat(y.variacao_percentual) - toFloat(x.variacao_percentual))[0];
  const pesa = [...comPosicao].sort((x, y) => toFloat(y.total_atual) - toFloat(x.total_atual))[0];

  return (
    <>
      <div className="n-col n-abas-topo">{abas}</div>
      <Deck key={classe}>
        <Slide rotulo={titulo}
          titulo={total > 0 ? <>{titulo}: <V t={fmtBRL(total)} /></> : <>Nenhuma posição em {titulo}</>}>
          <Corpo>
            {total <= 0 ? "Registre posições nesta classe para visualizar a análise."
              : <>
                  {diff > 0 ? <>Sobre <b><V t={fmtBRL(aportado)} /></b> aportados, o ganho é de <b><V t={fmtBRL(diff)} /></b> (<V t={sPct(pctVar)} />).</>
                    : diff < 0 ? <>Sobre <b><V t={fmtBRL(aportado)} /></b> aportados, a perda é de <b><V t={fmtBRL(Math.abs(diff))} /></b> (<V t={sPct(pctVar)} />).</>
                    : <>O valor atual é igual aos <b><V t={fmtBRL(aportado)} /></b> aportados.</>}
                  {" "}A classe representa <V t={`${num1(pctPatr)}%`} /> do patrimônio{meta > 0 ? <>, diante de uma meta de <V t={`${num1(meta, 0)}%`} /></> : null}.
                  {rende && pesa && comPosicao.length > 1
                    ? (rende.ticker === pesa.ticker
                      ? <> <b>{String(rende.ticker).toUpperCase()}</b> é a maior posição e a de melhor rentabilidade (<V t={sPct(toFloat(rende.variacao_percentual))} />).</>
                      : <> Melhor rentabilidade: <b>{String(rende.ticker).toUpperCase()}</b> (<V t={sPct(toFloat(rende.variacao_percentual))} />). Maior posição: <b>{String(pesa.ticker).toUpperCase()}</b>.</>)
                    : null}
                </>}
          </Corpo>
          <Resumo itens={[
            { rot: "Atual", texto: fmtBRL(total) },
            { rot: "Aportado", texto: fmtBRL(aportado) },
            { rot: "Variação", texto: sBRL0(diff), pct: sPct(pctVar), cor: corN(diff) },
          ]} />
        </Slide>

        {lista.length > 0 && (
          <Slide rotulo="Carteira" titulo={<>{plural(lista.length, "ativo", "ativos")} em {titulo}</>}>
            <Corpo>Selecione um ativo para consultar os detalhes da posição.</Corpo>
            <div className="n-ativos n-ativos-cards">
              {lista.map(at => <LinhaAtivo key={at.ticker} ativo={at} destaque={at.ticker === destaque} onAbrir={setAberto} />)}
            </div>
          </Slide>
        )}
      </Deck>
      {aberto && <ModalDetalheAtivo ativo={aberto} onFechar={() => setAberto(null)} />}
    </>
  );
}

/* ─────────────── Página: Retornos ─────────────── */

const ABAS_HEATMAP = [
  { id: "lucros",    titulo: "Lucros"    },
  { id: "prejuizos", titulo: "Prejuízos" },
];

function SlideLucros({ ativos, ...resto }) {
  const [aba, setAba] = useState("lucros");
  const [sel, setSel] = useState(null);
  const comPosicao = ativos.filter(a => toFloat(a.total_atual) > 0);
  const lucros = comPosicao.filter(a => toFloat(a.variacao_total) > 0);
  const prejuizos = comPosicao.filter(a => toFloat(a.variacao_total) < 0);
  const liquido = comPosicao.reduce((s, a) => s + toFloat(a.variacao_total), 0);
  const investido = comPosicao.reduce((s, a) => s + toFloat(a.total_investido), 0);
  const pctLiq = investido > 0 ? (liquido / investido) * 100 : 0;
  const lista = [...(aba === "lucros" ? lucros : prejuizos)].sort((x, y) => toFloat(y.variacao_percentual) - toFloat(x.variacao_percentual));
  const somaL = lucros.reduce((s, a) => s + toFloat(a.variacao_total), 0);
  const somaP = prejuizos.reduce((s, a) => s + toFloat(a.variacao_total), 0);

  return (
    <Slide rotulo="Lucros e prejuízos" {...resto}
      titulo={<>{plural(lucros.length, "ativo", "ativos")} com lucro e {prejuizos.length === 0 ? "nenhum com prejuízo" : <>{prejuizos.length} com prejuízo</>}</>}>
      <Corpo>
        O resultado líquido das posições é de <b><V t={sBRL0(liquido)} /></b> (<V t={sPct(pctLiq)} />) sobre o valor investido.
        {" "}Total de lucros: <V t={fmtBRL(somaL)} />.{prejuizos.length > 0 ? <> Total de prejuízos: <V t={fmtBRL(Math.abs(somaP))} />.</> : null}
      </Corpo>
      <AbasAtivos abas={ABAS_HEATMAP} valor={aba} onChange={setAba} />
      {lista.length === 0 ? (
        <p className="n-vazio">{aba === "lucros" ? "Nenhum ativo com lucro no momento." : "Nenhum ativo com prejuízo no momento."}</p>
      ) : (
        <div className="n-minis">
          {lista.map(at => {
            const vt = toFloat(at.variacao_total);
            return (
              <button type="button" className="n-mini" key={at.ticker} onClick={() => setSel(at)}
                aria-label={`Ver detalhes de ${String(at.ticker).toUpperCase()}`}>
                <LogoAtivo ticker={at.ticker} size={40} />
                <span className="n-mini-tk">{String(at.ticker).toUpperCase()}</span>
                <span className="n-mini-pct" style={{ color: corN(vt) }}><Anim txt={sPct(toFloat(at.variacao_percentual))} /></span>
                <span className="n-mini-val"><Anim txt={sBRL0(vt)} /></span>
              </button>
            );
          })}
        </div>
      )}
      {sel && <ModalDetalheAtivo ativo={sel} onFechar={() => setSel(null)} />}
    </Slide>
  );
}

function PaginaRetornos({ ativos, rentabilidade, proventos, onEditarRentabilidade, onEditarProventos }) {
  const rent = calcularRentabilidadeComDiferenca(rentabilidade);
  const acumulada = rent.length ? (rent.reduce((acc, d) => acc * (1 + d.valor / 100), 1) - 1) * 100 : 0;
  const anosRent = rent.length > 1 ? parseInt(rent[rent.length - 1].ano, 10) - parseInt(rent[0].ano, 10) : 0;
  const mediaRent = anosRent > 0 ? acumulada / anosRent : 0;
  const melhorR = rent.length > 1 ? [...rent].sort((x, y) => y.valor - x.valor)[0] : null;
  const piorR = rent.length > 1 ? [...rent].sort((x, y) => x.valor - y.valor)[0] : null;
  const iMelhorR = melhorR ? rent.findIndex(r => r.ano === melhorR.ano) : -1;

  const prov = (proventos ?? []).map(r => ({ ano: String(r.ano ?? ""), valor: toFloat(r.total_ano) })).filter(r => r.ano)
    .sort((a, b) => parseInt(a.ano, 10) - parseInt(b.ano, 10));
  const totalProv = prov.reduce((s, r) => s + r.valor, 0);
  const anosProv = prov.length > 1 ? parseInt(prov[prov.length - 1].ano, 10) - parseInt(prov[0].ano, 10) : 0;
  const mediaProv = anosProv > 0 ? totalProv / anosProv : 0;
  const melhorP = prov.length > 1 ? [...prov].sort((x, y) => y.valor - x.valor)[0] : null;

  const comPosicao = (ativos ?? []).some(a => toFloat(a.total_atual) > 0);

  return (
    <Deck>
      <Slide rotulo="Rentabilidade" acao={onEditarRentabilidade && <BotaoLapis onClick={onEditarRentabilidade} rotulo="Editar rentabilidade" />}
        titulo={rent.length === 0 ? "Nenhuma rentabilidade cadastrada"
          : anosRent > 0 ? <>Rentabilidade média anual: <V t={sPct(mediaRent, 2)} /></>
          : <>Rentabilidade em {rent[0].ano}: <V t={sPct(rent[0].valor, 2)} /></>}>
        {rent.length === 0 ? (
          <Corpo>Registre a rentabilidade anual no ícone de edição para acompanhar sua evolução.</Corpo>
        ) : (
          <>
            <Corpo>
              Rentabilidade acumulada desde {rent[0].ano}: <b><V t={sPct(acumulada)} /></b>.
              {melhorR && piorR ? <> Melhor ano: {melhorR.ano} (<V t={sPct(melhorR.valor, 2)} />). Menor resultado: {piorR.ano} (<V t={sPct(piorR.valor, 2)} />).</> : null}
            </Corpo>
            <LinhaSuave
              dados={rent.map(r => ({ rotulo: r.ano, valor: r.valor, diff: r.diferenca }))}
              zero fmt={v => sPct(v, 2)}
              extra={d => (d.diff != null ? { texto: <><span style={{ color: corN(d.diff) }}><V t={`${sinalCompleto(d.diff)}${num1(Math.abs(d.diff), 2)}%`} /></span> no ano</> } : null)}
            />
          </>
        )}
      </Slide>

      <Slide rotulo="Proventos" acao={onEditarProventos && <BotaoLapis onClick={onEditarProventos} rotulo="Editar proventos" />}
        titulo={prov.length === 0 ? "Nenhum provento cadastrado" : <>Total recebido em proventos: <V t={fmtBRL(totalProv)} /></>}>
        {prov.length === 0 ? (
          <Corpo>Registre o total recebido em cada ano no ícone de edição.</Corpo>
        ) : (
          <>
            <Corpo>
              {mediaProv > 0 ? <>Média anual de <b><V t={fmtBRL(mediaProv)} /></b>, equivalente a <V t={fmtBRL(mediaProv / 12)} /> por mês.</> : <>Total recebido em {prov[0].ano}: <b><V t={fmtBRL(prov[0].valor)} /></b>.</>}
              {melhorP ? <> Maior resultado anual: <V t={fmtBRL(melhorP.valor)} />, em {melhorP.ano}.</> : null}
            </Corpo>
            <Barras dados={prov.map(r => ({ rotulo: r.ano, topo: r.valor }))} />
          </>
        )}
      </Slide>

      {comPosicao && <SlideLucros ativos={ativos} />}
    </Deck>
  );
}

/* ─────────────── Página: Lançamentos ─────────────── */

function LinhaLancamento({ ativo, onEditar, mostrarClasse = false }) {
  const emDolar = ehClasseEmDolar(ativo.classe);
  const fmtPreco = emDolar ? fmtUSD : fmtBRL;
  const dolar = toFloat(ativo.dolar_compra), medio = toFloat(ativo.preco_medio);
  const dados = [
    { label: "Quantidade", valor: fmtNumero(ativo.quantidade) },
    { label: "Preço médio", valor: medio > 0 ? fmtPreco(medio) : "—" },
    ...(emDolar ? [{ label: "Dólar da compra", valor: dolar > 0 ? fmtBRL(dolar) : "—" }] : []),
    { label: "Meta", valor: `${fmtNumero(ativo.porcentagem_meta, 2)}%` },
  ];
  const classe = CLASSES_ATIVOS.find(c => c.classe === String(ativo.classe).toLowerCase().trim())?.titulo ?? "";
  return (
    <div className="n-lanc n-lanc-completo">
      <div className="n-lanc-topo">
        <LogoAtivo ticker={ativo.ticker} size={32} />
        <div className="n-ativo-nome">
          <span className="n-ativo-tk">{String(ativo.ticker).toUpperCase()}</span>
          <span className="n-ativo-sub">{mostrarClasse && classe ? `${classe}, ${ativo.nome}` : ativo.nome}</span>
        </div>
        <div className="n-lanc-dados" style={{ gridTemplateColumns: `repeat(${dados.length}, minmax(0, 1fr))` }}>
          {dados.map(d => (
            <div key={d.label} className="n-lanc-dado">
              <span className="n-lanc-rot">{d.label}</span>
              <span className="n-lanc-val"><Anim txt={d.valor} /></span>
            </div>
          ))}
        </div>
        <button type="button" className="n-edit" onClick={() => onEditar(ativo)} aria-label={`Editar ${String(ativo.ticker).toUpperCase()}`} title="Editar ativo"><IconeLapis /></button>
      </div>
    </div>
  );
}

function PaginaLancamentos({ ativos, saldoReserva, aba, onAbaChange, onAdicionar, onEditarAtivo, onEditarReserva }) {
  const [busca, setBusca] = useState("");
  const ehReserva = aba === "reserva";
  const doInvestimento = (ativos ?? []).filter(a => CLASSES_ATIVOS.some(c => c.classe === String(a.classe).toLowerCase().trim()));
  const comPosicao = doInvestimento.filter(a => toFloat(a.quantidade) > 0).length;
  const semPosicao = doInvestimento.length - comPosicao;
  const termo = busca.trim().toLowerCase();
  const lista = doInvestimento
    .filter(a => termo
      ? String(a.ticker).toLowerCase().includes(termo) || String(a.nome ?? "").toLowerCase().includes(termo)
      : String(a.classe).toLowerCase().trim() === aba)
    .sort((a, b) => String(a.ticker).localeCompare(String(b.ticker)));
  const tituloClasse = ABAS_LANCAMENTOS.find(a => a.id === aba)?.titulo ?? "";

  return (
    <div className="n-col n-col-larga n-deck">
      <section className="n-slide n-slide-livre">
        <div className="n-topo">
          <span className="n-rotulo">Lançamentos</span>
          {ehReserva
            ? <BotaoLapis onClick={onEditarReserva} rotulo="Editar reserva" />
            : <button type="button" className="n-edit n-edit-texto" onClick={() => onAdicionar(aba)} aria-label={`Adicionar em ${tituloClasse}`} title={`Adicionar em ${tituloClasse}`}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
                <span>Novo</span>
              </button>}
        </div>
        <h2 className="n-titulo">{plural(doInvestimento.length, "ativo cadastrado", "ativos cadastrados")}</h2>
        <Corpo>
          {comPosicao > 0 ? <><b>{comPosicao}</b> com posição</> : <>Nenhum ativo com posição</>}
          {semPosicao > 0 ? <> e {semPosicao} sem posição.</> : "."}
          {" "}Registre aqui suas compras; os indicadores das demais abas são calculados automaticamente.
        </Corpo>

        <div className="n-abas-linha">
          <AbasAtivos abas={ABAS_LANCAMENTOS} valor={aba} onChange={onAbaChange} />
          <label className="n-busca-chip">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="6.5" cy="6.5" r="4.5" stroke="currentColor" strokeWidth="1.6" />
              <line x1="10" y1="10" x2="14" y2="14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <input type="search" placeholder="Buscar ativo" value={busca} onChange={e => setBusca(e.target.value)} aria-label="Buscar ativo" />
          </label>
        </div>

        <Revela>
        {ehReserva && !termo ? (
          <div className="n-lanc">
            <div className="n-lanc-topo">
              <div className="n-ativo-nome">
                <span className="n-ativo-tk">Reserva</span>
                <span className="n-ativo-sub">Saldo atual</span>
              </div>
              <span className="n-ativo-val"><Anim txt={fmtBRL(saldoReserva)} /></span>
              <button type="button" className="n-edit" onClick={onEditarReserva} aria-label="Editar reserva" title="Editar reserva"><IconeLapis /></button>
            </div>
          </div>
        ) : lista.length === 0 ? (
          <p className="n-vazio">{termo ? "Nenhum ativo encontrado." : `Nenhum ativo cadastrado em ${tituloClasse}. Use o botão + para adicionar.`}</p>
        ) : (
          <div className="n-lancs">
            {lista.map(a => <LinhaLancamento key={a.ticker} ativo={a} onEditar={onEditarAtivo} mostrarClasse={!!termo} />)}
          </div>
        )}
        </Revela>
      </section>
    </div>
  );
}

/* ─────────────── Página: Finanças ─────────────── */

const ABAS_FINANCAS = [
  { id: "receita", titulo: "Receitas" },
  { id: "despesa", titulo: "Despesas" },
];

const NOVA_TRANSACAO_MARCADOR = "__nova_transacao__";

function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function novoIdTransacao() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function LinhaTransacao({ t, onEditar, indice = 0 }) {
  const receita = t.tipo === "receita";
  const valor = toFloat(t.valor);
  return (
    <div className="n-fin-row" style={{ "--i": Math.min(indice, 10) }}>
      <span className="n-fin-nome">{t.descricao || (receita ? "Receita" : "Despesa")}</span>
      <span className="n-fin-val" style={{ color: receita ? "var(--n-pos)" : "var(--n-neg)" }}>
        <Anim txt={`${receita ? "+" : "−"}${fmtBRL(valor)}`} />
      </span>
      <BotaoLapis onClick={() => onEditar(t)} rotulo={`Editar ${t.descricao || (receita ? "receita" : "despesa")}`} />
    </div>
  );
}

function PaginaFinancas({ financas, onAdicionar, onEditar }) {
  const [aba, setAba] = useState("receita");
  const [montado, setMontado] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setMontado(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const todas = financas ?? [];
  const soma = tipo => todas.filter(t => t.tipo === tipo).reduce((s, t) => s + toFloat(t.valor), 0);
  const receitas = soma("receita");
  const despesas = soma("despesa");
  const liquido = receitas - despesas;
  const gasto = receitas > 0 ? Math.round((despesas / receitas) * 100) : null;

  const ehReceita = aba === "receita";
  const lista = todas
    .filter(t => t.tipo === aba)
    .sort((x, y) => String(y.data).localeCompare(String(x.data)) || String(y.id).localeCompare(String(x.id)));

  const larguraBarra = !montado ? 0 : receitas + despesas === 0 ? 50 : (receitas / (receitas + despesas)) * 100;

  return (
    <div className="n-col n-col-larga n-deck">
      <section className="n-slide n-slide-livre">
        <div className="n-topo">
          <span className="n-rotulo">Finanças</span>
          <button type="button" className="n-edit n-edit-texto" onClick={() => onAdicionar(aba)} aria-label="Novo lançamento" title="Novo lançamento">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
                <span>Novo</span>
          </button>
        </div>

        <h2 className="n-titulo">Total líquido</h2>
        <Destaque valor={sBRL0(liquido).replace(/^\+/, "")} />
        <Corpo>
          {todas.length === 0
            ? "Registre sua primeira receita ou despesa com o botão + para acompanhar o saldo."
            : <>Entraram <b><V t={fmtBRL(receitas)} /></b> em receitas e saíram <b><V t={fmtBRL(despesas)} /></b> em despesas, o que deixa um saldo {liquido > 0 ? "positivo" : liquido < 0 ? "negativo" : "zerado"}.</>}
        </Corpo>

        <Resumo itens={[
          { rot: "Receitas", texto: fmtBRL(receitas), ponto: "var(--n-pos)" },
          { rot: "Despesas", texto: fmtBRL(despesas), ponto: "var(--n-neg)" },
        ]} />

        <div className="n-bar2 n-fin-barra" aria-hidden="true">
          {(!montado || receitas > 0 || despesas === 0) && <span style={{ flex: `${larguraBarra} 1 0`, background: "var(--n-pos)" }} />}
          {(!montado || despesas > 0 || receitas === 0) && <span style={{ flex: `${100 - larguraBarra} 1 0`, background: "var(--n-neg)" }} />}
        </div>
        {gasto !== null && (
          <p className="n-fin-nota">
            Você {gasto <= 100 ? `poupou ${100 - gasto}% e gastou` : "gastou"} {gasto}% do que recebeu.
          </p>
        )}

        <AbasAtivos abas={ABAS_FINANCAS} valor={aba} onChange={setAba} />

        <Revela>
        {lista.length === 0 ? (
          <p className="n-vazio">
            Nada por aqui ainda. Toque em + para adicionar {ehReceita ? "uma receita" : "uma despesa"}.
          </p>
        ) : (
          <div className="n-fin-lista" key={aba}>
            {lista.map((t, i) => <LinhaTransacao key={t.id} t={t} indice={i} onEditar={onEditar} />)}
          </div>
        )}
        </Revela>
      </section>
    </div>
  );
}

function ModalTransacao({ form, onChange, onSalvar, onExcluir, isNovo, onFechar }) {
  const [confirmando, setConfirmando] = useState(false);
  const receita = form.tipo === "receita";
  const valido = parseBRLInput(form.valor) > 0 && form.descricao.trim().length > 0;
  const txtValor = form.valor || "0,00";
  return (
    <ModalFinancas titulo={isNovo ? "Novo lançamento" : "Editar lançamento"} onFechar={onFechar} className="modal-transacao">
      <div className="n-seg" role="tablist" aria-label="Tipo de lançamento">
        <div className="n-seg-thumb" style={{ transform: receita ? "none" : "translateX(100%)" }} />
        <button type="button" role="tab" aria-selected={receita} className={receita ? "on" : ""} onClick={() => onChange({ ...form, tipo: "receita" })}>Receita</button>
        <button type="button" role="tab" aria-selected={!receita} className={!receita ? "on" : ""} onClick={() => onChange({ ...form, tipo: "despesa" })}>Despesa</button>
      </div>

      <div className="form-grupo">
        <label className="campo-titulo">Nome</label>
        <input
          className="form-input"
          autoFocus={isNovo}
          placeholder={receita ? "Ex: Salário" : "Ex: Mercado"}
          value={form.descricao}
          onChange={e => onChange({ ...form, descricao: e.target.value })}
        />
      </div>

      <div className="n-amt">
        <span>R$</span>
        <input
          className={form.valor ? "has" : ""}
          type="text"
          inputMode="numeric"
          placeholder="0,00"
          aria-label="Valor"
          value={form.valor}
          style={{ width: `${Math.max(txtValor.length, 4)}ch` }}
          onChange={e => onChange({ ...form, valor: formatarBRLInput(e.target.value) })}
        />
      </div>

      <div className="ml-acoes">
        <button className="form-botao" onClick={onSalvar} disabled={!valido}>
          {isNovo ? (receita ? "Adicionar receita" : "Adicionar despesa") : "Salvar"}
        </button>

        {!isNovo && (
          <button className="form-botao form-botao-perigo" onClick={() => (confirmando ? onExcluir() : setConfirmando(true))}>
            {confirmando ? "Confirmar" : "Excluir"}
          </button>
        )}
      </div>
    </ModalFinancas>
  );
}

function montarMetricasAtivo(ativo, soMeta = false) {
  const ehUSD = ["stock", "reit"].includes(String(ativo.classe).toLowerCase().trim());
  const cot   = toFloat(ativo.cotacao);
  const qtd   = toFloat(ativo.quantidade);
  const pm    = toFloat(ativo.preco_medio);
  const ti    = toFloat(ativo.total_investido);
  const ta    = toFloat(ativo.total_atual);
  const vt    = toFloat(ativo.variacao_total);
  const vpct  = toFloat(ativo.variacao_percentual);
  const pmeta = toFloat(ativo.porcentagem_meta);
  const pat   = toFloat(ativo.porcentagem_atual);
  const psf   = toFloat(ativo.porcentagem_sobrando_faltando);

  const textoSF = psf > 0 ? "Acima da meta" : psf < 0 ? "Abaixo da meta" : "Na meta";
  const s   = sinal(vt);
  const ssf = sinalCompleto(psf);

  const metricas = soMeta
    ? [
        { titulo: "Atual", valor: `${pat.toFixed(2)}%`,                  cor: null        },
        { titulo: "Meta",  valor: `${pmeta.toFixed(2)}%`,               cor: null        },
        { titulo: textoSF, valor: `${ssf}${Math.abs(psf).toFixed(2)}%`, cor: corVar(psf) },
      ]
    : [
        { titulo: "Cotação",         valor: ehUSD ? fmtUSD(cot) : fmtBRL(cot), cor: null        },
        { titulo: "Quantidade",      valor: String(qtd),                         cor: null        },
        { titulo: "Preço médio",     valor: ehUSD ? fmtUSD(pm) : fmtBRL(pm),   cor: null        },
        { titulo: "Total investido", valor: fmtBRL(ti),                          cor: null        },
        { titulo: "Total atual",     valor: fmtBRL(ta),                          cor: null        },
        { titulo: "Variação",        valor: `${s}${fmtBRL(vt)}`,                cor: corVar(vt)  },
        { titulo: "Variação %",      valor: `${s}${vpct.toFixed(2)}%`,          cor: corVar(vt)  },
        { titulo: "% Meta",          valor: `${pmeta.toFixed(2)}%`,             cor: null        },
        { titulo: "% Atual",         valor: `${pat.toFixed(2)}%`,               cor: null        },
        { titulo: textoSF,           valor: `${ssf}${Math.abs(psf).toFixed(2)}%`, cor: corVar(psf) },
      ];
  return { metricas, pat };
}

function ModalDetalheAtivo({ ativo, onFechar }) {
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onFechar();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onFechar]);

  const { metricas } = montarMetricasAtivo(ativo);

  return (
    <ModalFinancas titulo="" onFechar={onFechar} className="modal-ativo-detalhe">
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-4)", marginTop: "calc(var(--space-4) * -2.5)", marginBottom: "calc(var(--space-4) * -1)" }}>
        <LogoAtivo ticker={ativo.ticker} size={72} />
        <div style={{ minWidth: 0 }}>
          <div className="ativo-nome-ticker">{String(ativo.ticker).toUpperCase()}</div>
          <div className="ativo-nome-texto">{ativo.nome}</div>
        </div>
      </div>
      <div className="divisor" />
      <div style={{ marginBottom: "calc(var(--space-4) * -1)" }}>
        {metricas.map((m) => (
          <ListRow key={m.titulo} label={m.titulo} value={m.valor} valueColor={m.cor} plain />
        ))}
      </div>
    </ModalFinancas>
  );
}

function ModalFinancas({ titulo, onFechar, children, className }) {
  const [saindo, setSaindo] = useState(false);
  const fechar = () => {
    if (saindo) return;
    setSaindo(true);
    setTimeout(onFechar, 200);
  };
  const atr = saindo ? { "data-saindo": "" } : {};

  // Teclado virtual (celular). Dois sinais, porque os navegadores se comportam de formas diferentes:
  //  1) visualViewport encolhe (Chrome/Safari padrão) -> usamos a área realmente visível;
  //  2) o layout inteiro encolhe (PWA, Samsung Internet, resizes-content) -> a altura "innerHeight" muda.
  // Além disso, consideramos "teclado aberto" sempre que um campo de texto do popup está focado
  // num aparelho de toque, sem depender de um limite de pixels (que falhava em alguns celulares).
  const overlayRef = useRef(null);
  const toqueComecouNoFundo = useRef(false);
  const [vv, setVv] = useState(null);
  const [campoFocado, setCampoFocado] = useState(false);
  const [tecladoPorTamanho, setTecladoPorTamanho] = useState(false);
  // O botão "voltar"/"ocultar" do Android fecha o teclado sem tirar o foco do campo.
  // Quando detectamos isso, o popup volta ao centro até o campo ser tocado de novo.
  const [tecladoOculto, setTecladoOculto] = useState(false);
  const tecladoEstavaAberto = useRef(false);
  // API VirtualKeyboard (Chromium/WebView): avisa quando o teclado abre/fecha, inclusive pela setinha
  // de ocultar, que não dispara "blur". Usada só em WebView, onde o teclado não redimensiona a página.
  const [tecladoAltura, setTecladoAltura] = useState(0);

  useEffect(() => {
    const v = window.visualViewport;
    let alturaMax = Math.max(window.innerHeight, v ? v.height : 0);
    const atualizar = () => {
      const h = v ? v.height : window.innerHeight;
      // Sem campo focado, a altura "cheia" pode ter mudado (rotação, barra do navegador): reaprende.
      if (!document.activeElement || !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        alturaMax = Math.max(window.innerHeight, h);
      }
      const aberto = alturaMax - h > 100;
      if (tecladoEstavaAberto.current && !aberto) setTecladoOculto(true);
      tecladoEstavaAberto.current = aberto;
      setTecladoPorTamanho(aberto);
      if (v) setVv({ top: v.offsetTop, left: v.offsetLeft, width: v.width, height: v.height });
    };
    atualizar();
    window.addEventListener("resize", atualizar);
    v?.addEventListener("resize", atualizar);
    v?.addEventListener("scroll", atualizar);
    return () => {
      window.removeEventListener("resize", atualizar);
      v?.removeEventListener("resize", atualizar);
      v?.removeEventListener("scroll", atualizar);
    };
  }, []);

  useEffect(() => {
    const vk = typeof navigator !== "undefined" ? navigator.virtualKeyboard : null;
    if (!vk || !/;\s*wv\)/.test(navigator.userAgent || "")) return;
    const antes = vk.overlaysContent;
    try { vk.overlaysContent = true; } catch {}
    let abriu = false;
    const aoMudar = () => {
      const h = Math.round(vk.boundingRect?.height || 0);
      setTecladoAltura(h);
      if (h > 50) { abriu = true; setTecladoOculto(false); }
      else if (abriu) { abriu = false; setTecladoOculto(true); }
    };
    vk.addEventListener("geometrychange", aoMudar);
    return () => {
      vk.removeEventListener("geometrychange", aoMudar);
      try { vk.overlaysContent = antes; } catch {}
    };
  }, []);

  // Detecta foco em campos de texto dentro do popup (inclusive o autoFocus ao abrir).
  useEffect(() => {
    const ehCampoTexto = (el) =>
      !!el && (el.tagName === "TEXTAREA" ||
        (el.tagName === "INPUT" && !/^(checkbox|radio|button|submit|range|color|file)$/i.test(el.type || "text")));
    const checar = () => {
      const el = document.activeElement;
      setCampoFocado(ehCampoTexto(el) && !!overlayRef.current?.contains(el));
    };
    const aoFocarCampo = () => { setTecladoOculto(false); checar(); };
    // Tocar num campo (mesmo já focado) reabre o teclado; tocar fora dele tira o foco e fecha o teclado.
    const aoTocar = (e) => {
      if (!overlayRef.current?.contains(e.target)) return;
      if (ehCampoTexto(e.target)) { setTecladoOculto(false); return; }
      if (e.target.closest?.("label, select, option")) return;
      const el = document.activeElement;
      if (ehCampoTexto(el)) el.blur();
    };
    const aoSair = () => setTimeout(checar, 0); // espera o próximo campo receber foco
    document.addEventListener("focusin", aoFocarCampo);
    document.addEventListener("focusout", aoSair);
    document.addEventListener("pointerdown", aoTocar, true);
    checar();
    const t = setTimeout(checar, 50);
    return () => {
      clearTimeout(t);
      document.removeEventListener("focusin", aoFocarCampo);
      document.removeEventListener("focusout", aoSair);
      document.removeEventListener("pointerdown", aoTocar, true);
    };
  }, []);

  const toque = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse), (max-width: 640px)").matches;

  // Telas pequenas: popups de edição/adição descem do topo e ocupam tudo até o teclado
  // (ou a tela inteira, quando o teclado está fechado). O detalhe do ativo continua como era.
  const [telaPequena, setTelaPequena] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.("(max-width: 640px)").matches
  );
  useEffect(() => {
    const mq = window.matchMedia?.("(max-width: 640px)");
    if (!mq) return;
    const aoMudarTela = () => setTelaPequena(mq.matches);
    aoMudarTela();
    mq.addEventListener?.("change", aoMudarTela);
    return () => mq.removeEventListener?.("change", aoMudarTela);
  }, []);
  const modoTopo = telaPequena && !/modal-ativo-detalhe/.test(className || "");

  const tecladoAberto = !tecladoOculto && (tecladoPorTamanho || tecladoAltura > 50 || (campoFocado && toque));

  // Ao focar um campo, garante que ele fique visível dentro do popup.
  const aoTecla = (e) => {
    if (e.key === "Enter" && e.target?.tagName === "INPUT") e.target.blur(); // tecla "Ir/OK" fecha o teclado
  };
  const aoFocar = (e) => {
    const el = e.target;
    if (!el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    setTimeout(() => el.scrollIntoView?.({ block: "nearest", behavior: "smooth" }), 350);
  };

  // Com o teclado aberto, o overlay passa a cobrir exatamente a área visível (acima do teclado)
  // e o popup sobe para o topo dela, rolando internamente se o conteúdo for maior.
  const estiloOverlay = tecladoAberto && !modoTopo
    ? {
        ...(vv ? { top: vv.top, left: vv.left, right: "auto", bottom: "auto", width: vv.width, height: vv.height } : {}),
        ...(tecladoAltura > 50 ? { top: 0, bottom: "auto", height: Math.max(200, window.innerHeight - tecladoAltura) } : {}),
        boxSizing: "border-box",
        alignItems: modoTopo ? "stretch" : "flex-start",
        padding: modoTopo ? 0 : "8px var(--space-4) 8px",
        overflow: "hidden",
      }
    : undefined;
  // Plano B (WebView de APK etc.): o app não é avisado do tamanho do teclado. Com um campo focado e
  // nenhum encolhimento detectado, limitamos o popup à metade superior da tela, que o teclado
  // (cerca de 40-45% da altura) não alcança; o conteúdo rola por dentro.
  const tecladoSemSinal = tecladoAberto && campoFocado && toque && !tecladoPorTamanho && tecladoAltura <= 50;
  // Telas pequenas: o popup fica SEMPRE em tela inteira; se o teclado cobrir a página em vez de
  // redimensioná-la, ganha um espaço extra no fim da rolagem para o último campo não ficar escondido.
  const tecladoCobre = modoTopo && tecladoAberto
    ? (tecladoAltura > 50
        ? tecladoAltura
        : (vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.top)) : 0))
    : 0;
  const estiloSheet = modoTopo
    ? (tecladoCobre > 0 ? { paddingBottom: `calc(${tecladoCobre}px + var(--space-4))` } : undefined)
    : tecladoAberto
      ? { maxHeight: tecladoSemSinal ? "min(100%, 54vh)" : "100%", overscrollBehavior: "contain" }
      : undefined;
  const classeOverlay = `modal-overlay${modoTopo ? " modal-overlay-topo" : ""}`;
  const atrTopo = modoTopo ? { "data-teclado": tecladoAberto ? "aberto" : "fechado" } : {};

  return createPortal(
    <div
      ref={overlayRef}
      className={classeOverlay}
      style={estiloOverlay}
      onPointerDown={e => { toqueComecouNoFundo.current = e.target === e.currentTarget; }}
      onClick={e => {
        // Só fecha se o toque COMEÇOU no fundo. Ao tocar num campo, o popup sobe para o topo e o
        // fundo passa a ficar sob o dedo; sem essa checagem o "click" caía no fundo e fechava o popup.
        if (e.target === e.currentTarget && toqueComecouNoFundo.current) fechar();
        toqueComecouNoFundo.current = false;
      }}
      {...atr}
    >
      <div className={`modal-sheet${modoTopo ? " modal-topo" : ""}${className ? ` ${className}` : ""}`} style={estiloSheet} onFocus={aoFocar} onKeyDown={aoTecla} {...atr} {...atrTopo}>
        <div className="modal-header">
          <h3 className="modal-titulo">{titulo}</h3>
          <button className="modal-fechar" onClick={fechar} aria-label="Fechar">✕</button>
        </div>
        {children}
      </div>
    </div>,
    document.body
  );
}

function ModalAtivo({ ticker, form, onChange, onSalvar, onLimpar, temDados, onFechar, isNovo }) {
  const precoEmDolar = ehClasseEmDolar(form.classe);

  function trocarClasse(novaClasse) {
    const valor = parseMoedaInput(form.preco_medio, form.classe);
    onChange({
      ...form,
      classe: novaClasse,
      preco_medio: valor ? numParaMoedaInput(valor, novaClasse) : "",
    });
  }

  const tickerMudou = !isNovo && form.ticker.trim().toUpperCase() !== String(ticker).toUpperCase();

  return (
    <ModalFinancas titulo={isNovo ? "Novo ativo" : `Editar ${String(ticker).toUpperCase()}`} onFechar={onFechar} className="modal-lista modal-ativo-edicao">
      <div className="ml-tabela">
        <div className="ml-corpo ml-livre">
          <label className="ml-lin ml-meta ml-form">
            <span className="ml-rot">Ticker</span>
            <input
              className="ml-in ml-dir ml-campo"
              placeholder="Ex: AAPL"
              value={form.ticker}
              onChange={e => onChange({ ...form, ticker: e.target.value.toUpperCase() })}
            />
          </label>

          <label className="ml-lin ml-meta ml-form">
            <span className="ml-rot">Nome</span>
            <input
              className="ml-in ml-dir ml-campo"
              placeholder="Ex: Apple Inc."
              value={form.nome}
              onChange={e => onChange({ ...form, nome: e.target.value })}
            />
          </label>

          <div className="ml-lin ml-meta ml-form">
            <span className="ml-rot">Classe</span>
            <div className="ml-sel">
              <SeletorForm
                value={form.classe}
                onChange={trocarClasse}
                options={CLASSES_ATIVOS.map(c => ({ value: c.classe, label: c.titulo }))}
              />
            </div>
          </div>

          <label className="ml-lin ml-meta ml-form">
            <span className="ml-rot">Quantidade</span>
            <input
              className="ml-in ml-dir ml-campo"
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={form.quantidade}
              onChange={e => onChange({ ...form, quantidade: e.target.value })}
            />
          </label>

          <label className="ml-lin ml-meta ml-form">
            <span className="ml-rot">Preço médio ({precoEmDolar ? "US$" : "R$"})</span>
            <input
              className="ml-in ml-dir ml-campo"
              type="text"
              inputMode="numeric"
              placeholder={precoEmDolar ? "0.00" : "0,00"}
              value={form.preco_medio}
              onChange={e => onChange({ ...form, preco_medio: formatarMoedaInput(e.target.value, form.classe) })}
            />
          </label>

          {precoEmDolar && (
            <label className="ml-lin ml-meta ml-form">
              <span className="ml-rot">Dólar médio na compra (R$)</span>
              <input
                className="ml-in ml-dir ml-campo"
                type="text"
                inputMode="numeric"
                placeholder="0,00"
                value={form.dolar_compra ?? ""}
                onChange={e => onChange({ ...form, dolar_compra: formatarBRLInput(e.target.value) })}
              />
            </label>
          )}

          <label className="ml-lin ml-meta ml-form">
            <span className="ml-rot">Meta na classe (%)</span>
            <input
              className="ml-in ml-dir ml-campo"
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={form.porcentagem_meta}
              onChange={e => onChange({ ...form, porcentagem_meta: e.target.value })}
            />
          </label>
        </div>
      </div>

      {tickerMudou && (
        <p className="ml-nota">
          Ao salvar, os dados deste ativo serão movidos de {String(ticker).toUpperCase()} para {form.ticker.trim().toUpperCase() || "—"}.
          Utilize o mesmo ticker informado na planilha.
        </p>
      )}

      <div className="ml-acoes">
        <button className="form-botao" onClick={onSalvar}>{isNovo ? "Adicionar ativo" : "Salvar"}</button>
        {temDados && (
          <button className="form-botao form-botao-perigo" onClick={onLimpar}>Excluir ativo</button>
        )}
      </div>
    </ModalFinancas>
  );
}

function ModalReserva({ valor, onChangeValor, onSalvar, onFechar }) {
  return (
    <ModalFinancas titulo="Editar reserva" onFechar={onFechar} className="modal-lista">
      <div className="ml-tabela">
        <div className="ml-corpo ml-livre">
          <label className="ml-lin ml-meta ml-form">
            <span className="ml-rot">Valor atual (R$)</span>
            <input
              className="ml-in ml-dir ml-campo"
              type="text"
              inputMode="numeric"
              placeholder="0,00"
              aria-label="Valor atual da reserva (R$)"
              autoFocus
              value={valor}
              onChange={e => onChangeValor(e.target.value)}
            />
          </label>
        </div>
      </div>

      <button className="form-botao" onClick={onSalvar}>Salvar reserva</button>
    </ModalFinancas>
  );
}

function ModalListaAnos({ titulo, campos, linhas, onChange, onSalvar, onFechar, className }) {
  function atualizarLinha(i, campo, valor) {
    const novas = linhas.slice();
    novas[i] = { ...novas[i], [campo]: valor };
    onChange(novas);
  }

  function removerLinha(i) {
    onChange(linhas.filter((_, idx) => idx !== i));
  }

  function adicionarLinha() {
    const anoAtual = new Date().getFullYear();
    const anosExistentes = linhas.map(l => parseInt(l.ano, 10)).filter(n => !isNaN(n));
    const proximoAno = anosExistentes.length ? Math.max(...anosExistentes) + 1 : anoAtual;
    const nova = { ano: String(proximoAno) };
    campos.forEach(c => { nova[c.key] = ""; });
    onChange([...linhas, nova]);
  }

  const cols = `64px ${campos.map(() => "minmax(0, 1fr)").join(" ")} 32px`;

  return (
    <ModalFinancas titulo={titulo} onFechar={onFechar} className="modal-lista">
      <div className="ml-tabela" style={{ "--cols": cols }}>
        {linhas.length > 0 && (
          <div className="ml-cab">
            <span>Ano</span>
            {campos.map(c => <span key={c.key} className="ml-dir">{c.label}</span>)}
            <span />
          </div>
        )}
        <div className="ml-corpo">
          {linhas.map((linha, i) => (
            <div key={i} className="ml-lin">
              <input
                className="ml-in ml-ano"
                type="text"
                inputMode="numeric"
                placeholder="Ano"
                aria-label="Ano"
                value={linha.ano ?? ""}
                onChange={e => atualizarLinha(i, "ano", e.target.value)}
              />
              {campos.map(c => (
                <input
                  key={c.key}
                  className="ml-in ml-dir"
                  type="text"
                  inputMode="decimal"
                  placeholder="0,00"
                  aria-label={c.label}
                  value={linha[c.key] ?? ""}
                  onChange={e => atualizarLinha(i, c.key, c.signed ? formatarBRLInputSigned(e.target.value) : formatarBRLInput(e.target.value))}
                />
              ))}
              <button type="button" className="ml-x" onClick={() => removerLinha(i)} aria-label="Remover ano" title="Remover ano">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
              </button>
            </div>
          ))}
          {linhas.length === 0 && <div className="lista-anos-vazio">Nenhum ano cadastrado ainda.</div>}
        </div>
      </div>

      <div className="ml-acoes">
        <button className="form-botao" onClick={onSalvar}>Salvar</button>
        <button className="form-botao form-botao-secundario" onClick={adicionarLinha}>+ Adicionar ano</button>
      </div>
    </ModalFinancas>
  );
}

function ModalMetasAlocacao({ form, onChange, onSalvar, onFechar }) {
  const soma = ALOCACAO_CLASSES.reduce((t, c) => t + toFloat(form[c.sufixo]), 0);
  const fechou = Math.abs(soma - 100) < 0.005;
  return (
    <ModalFinancas titulo="Metas de alocação" onFechar={onFechar} className="modal-lista">
      <div className="ml-tabela">
        <div className="ml-corpo">
          {ALOCACAO_CLASSES.map(c => (
            <label className="ml-lin ml-meta" key={c.sufixo}>
              <span className="ml-rot">{c.titulo}</span>
              <span className="ml-pct">
                <input
                  className="ml-in ml-dir input-meta-alocacao"
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  aria-label={`Meta para ${c.titulo} (%)`}
                  value={form[c.sufixo] ?? ""}
                  onChange={e => onChange({ ...form, [c.sufixo]: e.target.value })}
                />
                <i>%</i>
              </span>
            </label>
          ))}
        </div>
        <div className="ml-total" style={{ color: fechou ? "var(--n-pos)" : "var(--n-sub)" }}>
          <span>Soma das metas</span>
          <b>{String(Math.round(soma * 100) / 100).replace(".", ",")}%</b>
        </div>
      </div>

      <button className="form-botao" onClick={onSalvar}>Salvar metas</button>
    </ModalFinancas>
  );
}

// ───────────────────────── Página Lançamentos ─────────────────────────
// Lista os ativos por classe (e a reserva) com todos os dados informados ao cadastrá-los.
// Adicionar e editar usam o mesmo formulário de ativo (ModalAtivo) do restante do app.

const ABAS_LANCAMENTOS = [
  ...CLASSES_ATIVOS.map(c => ({ id: c.classe, titulo: c.titulo })),
  { id: "reserva", titulo: "Reserva" },
];

function fmtNumero(n, max = 8) {
  return toFloat(n).toLocaleString("pt-BR", { maximumFractionDigits: max });
}

function IconeLapis() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z" />
    </svg>
  );
}

function numParaTexto(n) {
  if (!n) return "";
  return String(n).replace(".", ",");
}

function numParaBRLInput(n) {
  const v = toFloat(n);
  if (!v) return "";
  return v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function numParaMoedaInput(n, classe) {
  const v = toFloat(n);
  if (!v) return "";
  const locale = ehClasseEmDolar(classe) ? "en-US" : "pt-BR";
  return v.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Efeito de clique suave: marca o botão como "premido" por no mínimo 140ms,
// assim o toque rápido em telas pequenas também mostra o efeito (o :active sozinho some rápido demais).
function useEfeitoToque() {
  useEffect(() => {
    const SEL = "button, [role='button'], [role='tab']";
    const timers = new WeakMap();
    let atual = null;
    let inicio = 0;
    const baixo = e => {
      const el = e.target?.closest?.(SEL);
      if (!el || el.disabled) return;
      clearTimeout(timers.get(el));
      el.classList.remove("realce");
      el.classList.add("premido");
      atual = el;
      inicio = Date.now();
    };
    const cima = e => {
      if (!atual) return;
      const el = atual;
      atual = null;
      const toque = e?.pointerType && e.pointerType !== "mouse";
      clearTimeout(timers.get(el));
      timers.set(el, setTimeout(() => {
        el.classList.remove("premido");
        if (toque && e.type === "pointerup") {
          el.classList.add("realce");
          timers.set(el, setTimeout(() => el.classList.remove("realce"), 450));
        }
      }, Math.max(0, 140 - (Date.now() - inicio))));
    };
    document.addEventListener("pointerdown", baixo, { passive: true });
    document.addEventListener("pointerup", cima, true);
    document.addEventListener("pointercancel", cima, true);
    return () => {
      document.removeEventListener("pointerdown", baixo);
      document.removeEventListener("pointerup", cima, true);
      document.removeEventListener("pointercancel", cima, true);
    };
  }, []);
}

export default function App() {
  useEfeitoToque();
  const [dadosPlanilha, setDadosPlanilha] = useState(null);
  const [dadosLocais, setDadosLocais]     = useState(() => carregarDadosLocais());
  const [loading, setLoading]       = useState(true);
  const [erro, setErro]             = useState(null);
  const [scrolled, setScrolled]     = useState(false);
  const [tema, setTema] = useState(() => {
    if (typeof window === "undefined") return "dark";
    let salvo = "dark";
    try {
      salvo = localStorage.getItem("acumulei_tema") || "dark";
    } catch { /* localStorage indisponível */ }
    document.documentElement.setAttribute("data-theme", salvo);
    return salvo;
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", tema);
    try {
      localStorage.setItem("acumulei_tema", tema);
    } catch { /* localStorage indisponível */ }
  }, [tema]);

  // Troca de tema com animação: o novo tema se revela num círculo que se expande a partir do botão de tema (View Transitions API).
  // Sem suporte (ou com "reduzir movimento"), cai numa transição suave de cores.
  const alternarTema = useCallback((e) => {
    const novo = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    const aplicar = () => {
      document.documentElement.setAttribute("data-theme", novo);
      setTema(novo);
    };
    const reduzir = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (reduzir) { aplicar(); return; }

    // No smartphone a View Transitions API encolhe/desloca o layout (bordas laterais); lá usamos só a transição suave de cores.
    const mobile = window.matchMedia?.("(pointer: coarse), (max-width: 820px)").matches;

    if (!mobile && typeof document.startViewTransition === "function") {
      // origem do círculo: centro do botão clicado (ou centro da tela, se não houver evento)
      const alvo = e?.currentTarget?.getBoundingClientRect?.();
      const x = alvo ? alvo.left + alvo.width / 2 : window.innerWidth / 2;
      const y = alvo ? alvo.top + alvo.height / 2 : window.innerHeight / 2;
      // raio até o canto mais distante, para o círculo cobrir a tela inteira
      const raio = Math.hypot(Math.max(x, document.documentElement.clientWidth - x), Math.max(y, window.innerHeight - y));

      const t = document.startViewTransition(() => { flushSync(aplicar); });
      t.ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${raio}px at ${x}px ${y}px)`] },
          { duration: 700, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "both", pseudoElement: "::view-transition-new(root)" }
        );
      }).catch(() => {});
      return;
    }

    const html = document.documentElement;
    html.classList.add("tema-trocando");
    aplicar();
    setTimeout(() => html.classList.remove("tema-trocando"), 450);
  }, []);
  const [searchCmd, setSearchCmd] = useState(null);
  const [abaAtivos, setAbaAtivos] = useState(ABAS_ATIVOS[0].id);
  const [abaLancamentos, setAbaLancamentos] = useState(CLASSES_ATIVOS[0].classe);
  const [pagina, setPagina]         = useState("patrimonio");
  const scrollRef = useRef(null);
  const nuvemOkRef = useRef(false);

  const [ativoEditando, setAtivoEditando] = useState(null);
  const [formAtivo, setFormAtivo]         = useState({ ticker: "", nome: "", classe: "", quantidade: "", preco_medio: "", dolar_compra: "", porcentagem_meta: "", cotacao: "" });

  const [reservaModalAberto, setReservaModalAberto] = useState(false);
  const [formReserva, setFormReserva]                 = useState("");

  const [metasModalAberto, setMetasModalAberto] = useState(false);
  const [formMetas, setFormMetas]                 = useState({});

  const [proventosModalAberto, setProventosModalAberto] = useState(false);
  const [formProventos, setFormProventos]                 = useState([]);

  const [evolucaoModalAberto, setEvolucaoModalAberto] = useState(false);
  const [formEvolucao, setFormEvolucao]                 = useState([]);

  const [rentabilidadeModalAberto, setRentabilidadeModalAberto] = useState(false);
  const [formRentabilidade, setFormRentabilidade]                 = useState([]);

  const [transacaoEditando, setTransacaoEditando] = useState(null);
  const [formTransacao, setFormTransacao]         = useState({ tipo: "despesa", descricao: "", valor: "", data: "", categoria: "" });

  const [cotacoesAntigas, setCotacoesAntigas] = useState(false);
  const veioDaNuvemRef   = useRef(false);   // evita regravar na nuvem o que acabou de vir dela
  const dadosLocaisRef   = useRef(dadosLocais);
  dadosLocaisRef.current = dadosLocais;
  const modalAbertoRef   = useRef(false);   // não sobrescreve edição em andamento ao sincronizar
  modalAbertoRef.current = !!(ativoEditando || reservaModalAberto || metasModalAberto || proventosModalAberto ||
    evolucaoModalAberto || rentabilidadeModalAberto || transacaoEditando);

  const [animPagina, setAnimPagina] = useState(null); // "esq" | "dir" | null (entrada da nova página)
  const paginaRef = useRef(pagina);
  paginaRef.current = pagina;

  const irParaPagina = useCallback((p) => {
    // Lançamentos sempre abre na aba Stocks
    if (p === "lancamentos") setAbaLancamentos(CLASSES_ATIVOS[0].classe);
    // direção da entrada: página à direita na ordem do menu entra vindo da direita; à esquerda, vindo da esquerda
    const de = PAGINAS.findIndex(x => x.id === paginaRef.current);
    const para = PAGINAS.findIndex(x => x.id === p);
    setAnimPagina(para === de || para < 0 || de < 0 ? null : para > de ? "esq" : "dir");
    setPagina(p);
    scrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, []);

  // ── Navegação por gesto (mobile): arrastar para os lados troca de página ──
  // sinal -1: arrasto p/ esquerda (próxima); sinal +1: arrasto p/ direita (anterior)
  const mainRef = useRef(null);
  const toqueRef = useRef(null);
  const ocupadoRef = useRef(false);                    // animação de saída/retorno em andamento
  const rafRef = useRef(0);

  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const vizinhaDe = (dx) => {
    const idx = PAGINAS.findIndex(p => p.id === paginaRef.current);
    return PAGINAS[idx + (dx < 0 ? 1 : -1)] ?? null;
  };

  const reduzMovimento = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // p = progresso do deslize (0 = parada, 1 = totalmente fora)
  const aplicarFolha = (sinal, p, oy) => {
    const m = mainRef.current;
    if (!m) return;
    aplicarDeslize(m, sinal, Math.max(0, Math.min(p, 1)), window.innerWidth || 360, oy);
  };

  const animarFolha = (sinal, oy, de, para, dur, ease, fim) => {
    cancelAnimationFrame(rafRef.current);
    if (dur <= 0 || reduzMovimento()) { aplicarFolha(sinal, para, oy); fim?.(); return; }
    ocupadoRef.current = true;
    const t0 = performance.now();
    const passo = (t) => {
      const k = Math.min((t - t0) / dur, 1);
      aplicarFolha(sinal, de + (para - de) * ease(k), oy);
      if (k < 1) rafRef.current = requestAnimationFrame(passo);
      else { ocupadoRef.current = false; fim?.(); }
    };
    rafRef.current = requestAnimationFrame(passo);
  };

  const limparMain = () => {
    const m = mainRef.current, root = scrollRef.current;
    if (m) Object.assign(m.style, { transform: "", transformOrigin: "", opacity: "", willChange: "" });
    if (root) root.style.overflowY = "";
  };

  const iniciarToque = useCallback((e) => {
    toqueRef.current = null;
    if (ocupadoRef.current) return;                                        // espera a animação anterior
    if (e.touches.length !== 1) return;                                    // ignora pinça/zoom
    if (!window.matchMedia("(max-width: 768px)").matches) return;          // só telas pequenas
    if (modalAbertoRef.current) return;                                    // nunca com popup aberto
    const alvo = e.target;
    if (!(alvo instanceof Element)) return;
    if (alvo.closest("input, textarea, select, [contenteditable], [data-no-swipe], .navbar, .navbar-menu-dropdown, .navbar-menu-overlay")) return;
    // não rouba o gesto de áreas que rolam na horizontal (abas, tabelas, gráficos largos)
    for (let el = alvo; el && el !== e.currentTarget; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth + 1) {
        const ox = getComputedStyle(el).overflowX;
        if (ox === "auto" || ox === "scroll") return;
      }
    }
    const t = e.touches[0];
    toqueRef.current = { x: t.clientX, y: t.clientY, t: Date.now(), eixo: null, dx: 0, p: 0, oy: 0 };
  }, []);

  const moverToque = useCallback((e) => {
    const ini = toqueRef.current;
    if (!ini || ini.eixo === "v") return;
    const t = e.touches[0];
    const dx = t.clientX - ini.x;
    const dy = t.clientY - ini.y;
    if (!ini.eixo) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;               // folga antes de decidir o eixo
      ini.eixo = Math.abs(dx) > Math.abs(dy) * 1.2 ? "h" : "v";
      if (ini.eixo === "v") return;
      const m = mainRef.current, root = scrollRef.current;
      if (!m || !root) { ini.eixo = "v"; return; }
      // a dobra gira em torno do centro do que está visível, mesmo em páginas longas e roladas
      const rr = root.getBoundingClientRect(), mr = m.getBoundingClientRect();
      ini.oy = rr.top + root.clientHeight / 2 - mr.top;
      root.style.overflowY = "hidden";                                     // a folha em perspectiva não cria rolagem
      m.style.willChange = "transform, opacity";
    }
    ini.dx = dx;
    const W = window.innerWidth || 360;
    // pontas: sem página vizinha, a folha só "tenta" levantar um pouco e resiste
    ini.p = Math.min(Math.abs(dx) / (W * 0.9), 1) * (vizinhaDe(dx) ? 1 : 0.12);
    aplicarFolha(dx < 0 ? -1 : 1, ini.p, ini.oy);
  }, []);

  const finalizarToque = useCallback(() => {
    const ini = toqueRef.current;
    toqueRef.current = null;
    if (!ini || ini.eixo !== "h") return;
    const { dx, p, oy } = ini;
    const sinal = dx < 0 ? -1 : 1;
    const dt = Math.max(Date.now() - ini.t, 1);
    const prox = vizinhaDe(dx);
    const W = window.innerWidth || 360;
    // vira se passou de ~28% da largura, ou se foi um "flick" rápido
    const confirmou = !!prox && !modalAbertoRef.current &&
      (Math.abs(dx) > W * 0.28 || (Math.abs(dx) > 40 && Math.abs(dx) / dt > 0.5));

    if (!confirmou) {                                                      // a folha cai de volta ao lugar
      animarFolha(sinal, oy, p, 0, 120 + p * 300, k => 1 - Math.pow(1 - k, 3), limparMain);
      return;
    }
    animarFolha(sinal, oy, p, 1, 90 + (1 - p) * 300, k => 0.5 - 0.5 * Math.cos(Math.PI * k), () => {
      // página atual já saiu: troca o conteúdo e a nova entra do lado oposto
      irParaPagina(prox.id);                                               // o key do <main> remonta e limpa os estilos
      const root = scrollRef.current;
      if (root) root.style.overflowY = "";
    });
  }, [irParaPagina]);

  const cancelarToque = useCallback(() => {
    const ini = toqueRef.current;
    toqueRef.current = null;
    if (ini?.eixo === "h") animarFolha(ini.dx < 0 ? -1 : 1, ini.oy, ini.p, 0, 220, k => 1 - Math.pow(1 - k, 3), limparMain);
  }, []);

  useEffect(() => {
    async function carregarSeed(url, campo, vazio) {
      if (!vazio(dadosLocais[campo])) return;
      try {
        const r = await fetch(url);
        if (!r.ok) return;
        const seed = await r.json();
        setDadosLocais(prev => (vazio(prev[campo]) ? { ...prev, [campo]: seed } : prev));
      } catch (err) {
        console.warn("Seed indisponível:", url, err);
      }
    }
    carregarSeed(SEED_ATIVOS_URL,    "ativos",    v => Object.keys(v ?? {}).length === 0);
    carregarSeed(SEED_PROVENTOS_URL, "proventos", v => (v ?? []).length === 0);
    carregarSeed(SEED_EVOLUCAO_URL,  "evolucao",  v => (v ?? []).length === 0);
  }, []);

  useEffect(() => {
    async function load() {
      try {
        const [planilha, dadosNuvem] = await Promise.all([
          carregarPlanilha().catch(() => ({ ativos: [] })),
          carregarDadosLocaisNuvem(),
        ]);
        const baseLocal = normalizarDadosLocais(
          dadosNuvem && Object.keys(dadosNuvem).length > 0 ? dadosNuvem : carregarDadosLocais()
        );
        let linhasCotacao = await carregarCotacoes(baseLocal.ativos, planilha.ativos).catch(() => []);
        if (linhasCotacao.length === 0) {
          linhasCotacao = lerCacheCotacoes();
          if (linhasCotacao.length === 0) throw new Error("Não foi possível carregar as cotações.");
          setCotacoesAntigas(true);
        } else {
          salvarCacheCotacoes(linhasCotacao);
        }
        setDadosPlanilha({ ...planilha, ativos: linhasCotacao });
        if (dadosNuvem !== null)
          nuvemOkRef.current = true;
        if (dadosNuvem && Object.keys(dadosNuvem).length > 0) {
          veioDaNuvemRef.current = true;
          setDadosLocais(normalizarDadosLocais(dadosNuvem));
        }
      } catch (e) {
        setErro(String(e));
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  useEffect(() => {
    salvarDadosLocais(dadosLocais);
    if (loading)
      return;
    if (!nuvemOkRef.current)
      return;
    if (veioDaNuvemRef.current) { veioDaNuvemRef.current = false; return; }
    salvarDadosLocaisNuvem(dadosLocais);
  }, [dadosLocais, loading]);

  useEffect(() => {
    let ocupado = false;
    async function sincronizar() {
      if (document.visibilityState !== "visible" || ocupado) return;
      ocupado = true;
      try {
        const [dadosNuvem, planilha] = await Promise.all([
          carregarDadosLocaisNuvem(),
          carregarPlanilha().catch(() => null),
        ]);
        const baseLocal = normalizarDadosLocais(
          dadosNuvem && Object.keys(dadosNuvem).length > 0 ? dadosNuvem : carregarDadosLocais()
        );
        const linhasCotacao = await carregarCotacoes(baseLocal.ativos, planilha?.ativos ?? []).catch(() => []);
        if (linhasCotacao.length > 0) {
          setDadosPlanilha({ ...(planilha ?? {}), ativos: linhasCotacao });
          salvarCacheCotacoes(linhasCotacao);
          setCotacoesAntigas(false);
        } else {
          setCotacoesAntigas(true);
        }
        if (dadosNuvem !== null) {
          nuvemOkRef.current = true;
          // Com um modal aberto, não troca os dados por baixo do usuário.
          if (Object.keys(dadosNuvem).length > 0 && !modalAbertoRef.current) {
            const novo = normalizarDadosLocais(dadosNuvem);
            if (JSON.stringify(dadosLocaisRef.current) !== JSON.stringify(novo)) {
              veioDaNuvemRef.current = true;
              setDadosLocais(novo);
            }
          }
        }
      } finally {
        ocupado = false;
      }
    }
    document.addEventListener("visibilitychange", sincronizar);
    window.addEventListener("focus", sincronizar);
    window.addEventListener("online", sincronizar);
    return () => {
      document.removeEventListener("visibilitychange", sincronizar);
      window.removeEventListener("focus", sincronizar);
      window.removeEventListener("online", sincronizar);
    };
  }, []);

  // Ativo recém-cadastrado sem cotação: busca só as cotações (sem tocar nos dados salvos).
  const chavesAtivos = Object.keys(dadosLocais.ativos ?? {}).join("|");
  useEffect(() => {
    if (loading || !dadosPlanilha) return;
    const comCotacao = new Set((dadosPlanilha.ativos ?? []).map(r => String(r.ticker ?? "").trim().toLowerCase()));
    const faltam = Object.keys(dadosLocais.ativos ?? {}).some(k => !comCotacao.has(k.toLowerCase()));
    if (!faltam) return;
    let cancelado = false;
    carregarCotacoes(dadosLocais.ativos, dadosPlanilha.ativos)
      .then(linhas => { if (!cancelado && linhas.length > 0) setDadosPlanilha(p => ({ ...p, ativos: linhas })); })
      .catch(err => console.warn("Falha ao buscar cotações dos novos ativos:", err));
    return () => { cancelado = true; };
  }, [chavesAtivos, loading]);

  const handleScroll = useCallback(() => {
    const scrollTop = scrollRef.current?.scrollTop || 0;
    setScrolled(scrollTop > 10);
  }, []);

  const scrollToTop = () => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  function abrirEdicaoAtivo(ativo) {
    const extra = buscarExtraAtivo(dadosLocais.ativos, ativo.ticker);
    setFormAtivo({
      ticker: ativo.ticker,
      nome: extra.nome ?? "",
      classe: extra.classe ?? "",
      quantidade: numParaTexto(extra.quantidade),
      preco_medio: numParaMoedaInput(extra.preco_medio, extra.classe),
      dolar_compra: numParaBRLInput(extra.dolar_compra),
      porcentagem_meta: numParaTexto(extra.porcentagem_meta),
      cotacao: numParaTexto(extra.cotacao),
    });
    setAtivoEditando(ativo.ticker);
  }

  function abrirNovoAtivo(classePreSelecionada) {
    setFormAtivo({
      ticker: "",
      nome: "",
      classe: classePreSelecionada ?? "",
      quantidade: "",
      preco_medio: "",
      dolar_compra: "",
      porcentagem_meta: "",
      cotacao: "",
    });
    setAtivoEditando(NOVO_ATIVO_MARCADOR);
  }

  function salvarAtivo() {
    if (!ativoEditando) return;
    const isNovo = ativoEditando === NOVO_ATIVO_MARCADOR;
    const novoTicker = formAtivo.ticker.trim().toLowerCase() || (isNovo ? "" : String(ativoEditando).toLowerCase());
    if (!novoTicker)
      return;

    setDadosLocais(prev => {
      const ativos = { ...prev.ativos };
      if (!isNovo) {
        const chaveAntiga = Object.keys(ativos).find(
          k => k.toLowerCase() === String(ativoEditando).toLowerCase()
        );
        if (chaveAntiga && chaveAntiga !== novoTicker) {
          delete ativos[chaveAntiga];
        }
      }
      ativos[novoTicker] = {
        nome: formAtivo.nome.trim(),
        classe: formAtivo.classe,
        quantidade: toFloat(formAtivo.quantidade),
        preco_medio: parseMoedaInput(formAtivo.preco_medio, formAtivo.classe),
        dolar_compra: ehClasseEmDolar(formAtivo.classe) ? parseBRLInput(formAtivo.dolar_compra) : 0,
        porcentagem_meta: toFloat(formAtivo.porcentagem_meta),
        cotacao: toFloat(formAtivo.cotacao),
      };
      return { ...prev, ativos };
    });
    setAtivoEditando(null);
  }

  function limparAtivo() {
    if (!ativoEditando || ativoEditando === NOVO_ATIVO_MARCADOR) {
      setAtivoEditando(null);
      return;
    }
    setDadosLocais(prev => {
      const ativos = { ...prev.ativos };
      const chave = Object.keys(ativos).find(
        k => k.toLowerCase() === String(ativoEditando).toLowerCase()
      );
      if (chave) delete ativos[chave];
      return { ...prev, ativos };
    });
    setAtivoEditando(null);
  }

  function abrirNovaTransacao(aba) {
    setFormTransacao({ tipo: aba === "receita" ? "receita" : "despesa", descricao: "", valor: "", data: hojeISO(), categoria: "" });
    setTransacaoEditando(NOVA_TRANSACAO_MARCADOR);
  }

  function abrirEdicaoTransacao(t) {
    setFormTransacao({
      tipo: t.tipo === "receita" ? "receita" : "despesa",
      descricao: t.descricao ?? "",
      valor: numParaBRLInput(t.valor),
      data: t.data ?? hojeISO(),
      categoria: t.categoria ?? "",
    });
    setTransacaoEditando(t.id);
  }

  function salvarTransacao() {
    const valor = parseBRLInput(formTransacao.valor);
    if (!transacaoEditando || !(valor > 0)) return;
    const dados = {
      tipo: formTransacao.tipo,
      descricao: formTransacao.descricao.trim(),
      valor,
      data: formTransacao.data || hojeISO(),
      categoria: formTransacao.categoria.trim(),
    };
    setDadosLocais(prev => {
      const lista = prev.financas ?? [];
      const financas = transacaoEditando === NOVA_TRANSACAO_MARCADOR
        ? [...lista, { id: novoIdTransacao(), ...dados }]
        : lista.map(t => (t.id === transacaoEditando ? { ...t, ...dados } : t));
      return { ...prev, financas };
    });
    setTransacaoEditando(null);
  }

  function excluirTransacao() {
    if (transacaoEditando && transacaoEditando !== NOVA_TRANSACAO_MARCADOR) {
      setDadosLocais(prev => ({ ...prev, financas: (prev.financas ?? []).filter(t => t.id !== transacaoEditando) }));
    }
    setTransacaoEditando(null);
  }

  function abrirEdicaoReserva() {
    setFormReserva(numParaBRLInput(dadosLocais.reserva_atual));
    setReservaModalAberto(true);
  }

  function salvarReserva() {
    setDadosLocais(prev => ({
      ...prev,
      reserva_atual: parseBRLInput(formReserva),
    }));
    setReservaModalAberto(false);
  }

  function abrirEdicaoMetas() {
    const form = {};
    ALOCACAO_CLASSES.forEach(c => { form[c.sufixo] = numParaTexto(dadosLocais.metas[c.sufixo]); });
    setFormMetas(form);
    setMetasModalAberto(true);
  }

  function salvarMetas() {
    const metas = {};
    ALOCACAO_CLASSES.forEach(c => { metas[c.sufixo] = toFloat(formMetas[c.sufixo]); });
    setDadosLocais(prev => ({ ...prev, metas }));
    setMetasModalAberto(false);
  }

  function abrirEdicaoProventos() {
    setFormProventos(
      (dadosLocais.proventos ?? []).map(r => ({ ano: String(r.ano ?? ""), total_ano: formatarBRLInput(String(Math.round(toFloat(r.total_ano) * 100))) }))
    );
    setProventosModalAberto(true);
  }

  function salvarProventos() {
    const proventos = formProventos
      .map(r => ({ ano: String(r.ano ?? "").trim(), total_ano: parseBRLInput(r.total_ano) }))
      .filter(r => r.ano);
    setDadosLocais(prev => ({ ...prev, proventos }));
    setProventosModalAberto(false);
  }

  function abrirEdicaoEvolucao() {
    const anoAtual = String(new Date().getFullYear());
    setFormEvolucao(
      (dadosLocais.evolucao ?? [])
        .filter(r => String(r.ano ?? "") !== anoAtual)
        .map(r => ({ ano: String(r.ano ?? ""), valor: formatarBRLInput(String(Math.round(toFloat(r.valor) * 100))) }))
    );
    setEvolucaoModalAberto(true);
  }

  function salvarEvolucao() {
    const anoAtual = String(new Date().getFullYear());
    const evolucao = formEvolucao
      .map(r => ({ ano: String(r.ano ?? "").trim(), valor: parseBRLInput(r.valor) }))
      .filter(r => r.ano && r.ano !== anoAtual)
      .sort((a, b) => parseInt(a.ano, 10) - parseInt(b.ano, 10));

    setDadosLocais(prev => ({ ...prev, evolucao }));
    setEvolucaoModalAberto(false);
  }

  function abrirEdicaoRentabilidade() {
    setFormRentabilidade(
      (dadosLocais.rentabilidade ?? [])
        .map(r => ({ ano: String(r.ano ?? ""), valor: formatarBRLInputSigned(String(Math.round(toFloat(r.valor) * 100))) }))
    );
    setRentabilidadeModalAberto(true);
  }

  function salvarRentabilidade() {
    const rentabilidade = formRentabilidade
      .map(r => ({ ano: String(r.ano ?? "").trim(), valor: parseBRLInputSigned(r.valor) }))
      .filter(r => r.ano)
      .sort((a, b) => parseInt(a.ano, 10) - parseInt(b.ano, 10));

    setDadosLocais(prev => ({ ...prev, rentabilidade }));
    setRentabilidadeModalAberto(false);
  }

  const calc = useMemo(() => {
    if (!dadosPlanilha) return null;
    const ativos    = montarAtivos(dadosPlanilha.ativos, dadosLocais);
    const taxaDolar = calcularTaxaDolar(dadosPlanilha.ativos);
    const totais    = calcularTotais(ativos, dadosLocais.reserva_atual, taxaDolar);
    const alocacao  = calcularAlocacao(totais, dadosLocais.reserva_atual, dadosLocais.metas);
    return { ativos, taxaDolar, totais, alocacao };
  }, [dadosPlanilha, dadosLocais]);
  const reservas = useMemo(() => [{ reserva_atual: dadosLocais.reserva_atual }], [dadosLocais.reserva_atual]);

  if (loading) return (
    <>
      <Style />
      <Loading tema={tema} />
    </>
  );

  if (erro) return (
    <>
      <Style />
      <div className="loading-page">
        <div className="loading-box card">
          <div style={{ color: COR_BAIXA, fontSize: 18, textAlign: "center" }}>
            Não foi possível carregar os dados<br /><small>{erro}</small>
          </div>
        </div>
      </div>
    </>
  );

  const { ativos, taxaDolar, totais, alocacao } = calc;

  const ativoAtual = ativos.find(a => a.ticker === ativoEditando) ?? null;
  const novoAtivoAberto = ativoEditando === NOVO_ATIVO_MARCADOR;
  const modalAtivoAberto = novoAtivoAberto || !!ativoAtual;

  return (
    <>
      <Style />
      {cotacoesAntigas && (
        <div role="status" style={{ position: "fixed", bottom: 12, left: "50%", transform: "translateX(-50%)", zIndex: 60,
          padding: "6px 14px", borderRadius: 999, fontSize: 12, fontWeight: 600,
          background: "var(--bg3)", color: "var(--color-value)", border: "1px solid var(--border2)" }}>
          Sem conexão: exibindo as últimas cotações salvas
        </div>
      )}
      <div className="root" ref={scrollRef} onScroll={handleScroll} onTouchStart={iniciarToque} onTouchMove={moverToque} onTouchEnd={finalizarToque} onTouchCancel={cancelarToque}>
        <Navbar
          scrolled={scrolled}
          ativos={ativos}
          onSelectTicker={(ticker) => {
            if (pagina !== "ativos") irParaPagina("ativos");
            const classeDoAtivo = String(ativos.find(a => String(a.ticker) === String(ticker))?.classe ?? "").toLowerCase().trim();
            if (ABAS_ATIVOS.some(a => a.id === classeDoAtivo)) setAbaAtivos(classeDoAtivo);
            setSearchCmd({ ticker, v: Date.now() });
          }}
          pagina={pagina}
          onNavigate={irParaPagina}
          tema={tema}
          onAlternarTema={alternarTema}
        />
        <BotaoTopoFlutuante scrolled={scrolled} onTop={scrollToTop} />
        <main key={pagina} ref={mainRef} className={`main${animPagina ? " pagina-anim-" + animPagina : ""}`} onAnimationEnd={(e) => { if (e.target === e.currentTarget) setAnimPagina(null); }}>

          {pagina === "patrimonio" && (
            <PaginaPatrimonio totais={totais} evolucao={dadosLocais.evolucao} rentabilidade={dadosLocais.rentabilidade} onEditarEvolucao={abrirEdicaoEvolucao} />
          )}

          {pagina === "alocacao" && (
            <PaginaAlocacao ativos={ativos} totais={totais} alocacao={alocacao} onEditarMetas={abrirEdicaoMetas} />
          )}

          {pagina === "ativos" && (
            <PaginaAtivos
              aba={abaAtivos}
              onAba={(id) => { setAbaAtivos(id); setSearchCmd(null); }}
              ativos={ativos}
              totais={totais}
              alocacao={alocacao}
              reservas={reservas}
              searchCmd={searchCmd}
              scrollRef={scrollRef}
            />
          )}

          {pagina === "lancamentos" && (
            <PaginaLancamentos
              ativos={ativos}
              saldoReserva={toFloat(dadosLocais.reserva_atual)}
              aba={abaLancamentos}
              onAbaChange={setAbaLancamentos}
              onAdicionar={abrirNovoAtivo}
              onEditarAtivo={abrirEdicaoAtivo}
              onEditarReserva={abrirEdicaoReserva}
            />
          )}

          {pagina === "financas" && (
            <PaginaFinancas
              financas={dadosLocais.financas}
              onAdicionar={abrirNovaTransacao}
              onEditar={abrirEdicaoTransacao}
            />
          )}

          {pagina === "retornos" && (
            <PaginaRetornos
              ativos={ativos}
              rentabilidade={dadosLocais.rentabilidade}
              proventos={dadosLocais.proventos}
              onEditarRentabilidade={abrirEdicaoRentabilidade}
              onEditarProventos={abrirEdicaoProventos}
            />
          )}

          <footer className="app-footer">
            <span className="app-footer-linha">Meu programa de acompanhamento de patrimônio, investimentos e finanças.</span>
            <span className="app-footer-linha">Desenvolvido por Jakson Franceschini</span>
          </footer>
        </main>
      </div>

      {modalAtivoAberto && (
        <ModalAtivo
          ticker={novoAtivoAberto ? "" : ativoAtual.ticker}
          isNovo={novoAtivoAberto}
          form={formAtivo}
          onChange={setFormAtivo}
          onSalvar={salvarAtivo}
          onLimpar={limparAtivo}
          temDados={!novoAtivoAberto && Object.keys(dadosLocais.ativos ?? {}).some(k => k.toLowerCase() === String(ativoEditando).toLowerCase())}
          onFechar={() => setAtivoEditando(null)}
        />
      )}

      {reservaModalAberto && (
        <ModalReserva
          valor={formReserva}
          onChangeValor={v => setFormReserva(formatarBRLInput(v))}
          onSalvar={salvarReserva}
          onFechar={() => setReservaModalAberto(false)}
        />
      )}

      {transacaoEditando && (
        <ModalTransacao
          key={transacaoEditando}
          isNovo={transacaoEditando === NOVA_TRANSACAO_MARCADOR}
          form={formTransacao}
          onChange={setFormTransacao}
          onSalvar={salvarTransacao}
          onExcluir={excluirTransacao}
          onFechar={() => setTransacaoEditando(null)}
        />
      )}

      {metasModalAberto && (
        <ModalMetasAlocacao
          form={formMetas}
          onChange={setFormMetas}
          onSalvar={salvarMetas}
          onFechar={() => setMetasModalAberto(false)}
        />
      )}

      {proventosModalAberto && (
        <ModalListaAnos
          titulo="Editar proventos"
          campos={[{ key: "total_ano", label: "Total recebido no ano (R$)" }]}
          linhas={formProventos}
          onChange={setFormProventos}
          onSalvar={salvarProventos}
          onFechar={() => setProventosModalAberto(false)}
          className="modal-evolucao"
        />
      )}

      {evolucaoModalAberto && (
        <ModalListaAnos
          titulo="Editar evolução do patrimônio"
          campos={[
            { key: "valor", label: "Patrimônio no ano (R$)" },
          ]}
          linhas={formEvolucao}
          onChange={setFormEvolucao}
          onSalvar={salvarEvolucao}
          onFechar={() => setEvolucaoModalAberto(false)}
          className="modal-evolucao"
        />
      )}

      {rentabilidadeModalAberto && (
        <ModalListaAnos
          titulo="Editar rentabilidade"
          campos={[
            { key: "valor", label: "Rentabilidade no ano (%)", signed: true },
          ]}
          linhas={formRentabilidade}
          onChange={setFormRentabilidade}
          onSalvar={salvarRentabilidade}
          onFechar={() => setRentabilidadeModalAberto(false)}
          className="modal-evolucao"
        />
      )}
    </>
  );
}

function Style() {
  return (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&display=swap');
      @import url('https://fonts.googleapis.com/css2?family=Source+Sans+3:wght@200;300;400;500;600&display=swap');

      *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

      svg, svg *, .recharts-wrapper, .recharts-surface { outline: none !important; }
      svg:focus, svg *:focus { outline: none !important; }

            :root {
        --bg:             #0e0e13;
        --bg2:            #1c1c25;
        --bg3:            #111116;
        --bg4:            #2a2a36;
        --border:         transparent;
        --border2:        rgba(98, 114, 164, 0.24);
        --text:           #f8f8f2;
        --muted:          #9a9fbd;
        --accent:         #7c5cbf;
        --accent-h:       #9478dc;
        --accent-p:       #7c5cbf;
        --on-accent:      #ffffff;
        --pos:            #50fa7b;
        --neg:            #ff5555;
        --color-title:    #f8f8f2;
        --color-subtitle: #cfd0dc;
        --color-label:    #9a9fbd;
        --color-value:    #f8f8f2;
        --color-neutral:  #f8f8f2;
        --color-mono:     #ffffff;
        --navbar-bg:      rgba(28, 27, 34, 0.72);
        --navbar-border:  transparent;
        --spinner-track:  rgba(124, 92, 191, 0.2);

        --radius-card:    24px;
        --radius-subcard: calc(var(--radius-card) - 6px);

        --card-bg:        #1C1B22;
        --subcard-bg:     #30313F;

                --space-1:  4px;
        --space-2:  8px;
        --space-3:  12px;
        --space-4:  16px;
        --space-5:  20px;
        --space-6:  24px;
        --space-7:  28px;
        --space-8:  32px;

                --radius-sm:   12px;
        --radius-md:   16px;
        --radius-pill: 99px;

                --bar-track:  rgba(255, 255, 255, 0.07);

        --shadow-card:    0 1px 0 rgba(255,255,255,0.06) inset, 0 1px 2px rgba(0,0,0,0.5), 0 8px 16px -4px rgba(0,0,0,0.45), 0 28px 56px -16px rgba(0,0,0,0.65);
        --shadow-subcard: 0 1px 0 rgba(255,255,255,0.06) inset, 0 1px 2px rgba(0,0,0,0.4), 0 6px 14px -4px rgba(0,0,0,0.4), 0 14px 28px -10px rgba(0,0,0,0.35);
      }

      :root[data-theme="light"] {
        --card-bg:        var(--bg2);
        --subcard-bg:     var(--bg3);
        --bg:             #e9e7e2;
        --bg2:            #f6f6f4;
        --bg3:            #ebe9e4;
        --bg4:            #dedcd6;
        --border:         transparent;
        --border2:        rgba(40, 42, 54, 0.08);
        --text:           #282a36;
        --muted:          #6b6a72;
        --accent:         #7c5cbf;
        --accent-h:       #6a49bf;
        --accent-p:       #5b3fa0;
        --on-accent:      #ffffff;
        --pos:            #178a3c;
        --neg:            #d63a3a;
        --color-title:    #282a36;
        --color-subtitle: #4a4952;
        --color-label:    #66656d;
        --color-value:    #282a36;
        --color-neutral:  #282a36;
        --color-mono:     #000000;
        --navbar-bg:      rgba(246, 246, 244, 0.72);
        --navbar-border:  transparent;
        --spinner-track:  rgba(124, 92, 191, 0.15);
        --bar-track:      rgba(40, 42, 54, 0.07);

        --shadow-card:    0 1px 2px rgba(40,42,54,0.04), 0 4px 14px -6px rgba(40,42,54,0.08);
        --shadow-subcard: 0 1px 1px rgba(40,42,54,0.03);
      }

      html, body, #root {
        height: 100%;
        background-color: var(--bg);
        background-image:
          url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='matrix' values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.045 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E"),
          radial-gradient(ellipse 900px 520px at 50% -12%, rgba(255,255,255,0.05), transparent 60%),
          radial-gradient(ellipse 700px 460px at 105% 18%, rgba(255,255,255,0.03), transparent 55%),
          radial-gradient(ellipse 800px 500px at -10% 90%, rgba(255,255,255,0.02), transparent 55%),
          linear-gradient(180deg, #0e0e13 0%, #0e0e13 100%);
        background-repeat: repeat, no-repeat, no-repeat, no-repeat, no-repeat;
        background-attachment: scroll, scroll, scroll, scroll, fixed;
        color: var(--text);
        font-family: "Manrope", -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", sans-serif;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
        text-rendering: optimizeLegibility;
        transition: background-color 0.25s ease, color 0.25s ease;
      }

      :root[data-theme="light"] html,
      :root[data-theme="light"] body,
      :root[data-theme="light"] #root {
        background-image:
          url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.015 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E"),
          linear-gradient(180deg, #e9e7e2 0%, #e9e7e2 100%);
      }

      html, body { margin: 0; padding: 0; width: 100%; overflow: hidden; overscroll-behavior: none; }
      .root {
        height: 100vh;
        height: 100dvh;
        overflow-y: auto;
        overflow-x: hidden;
        position: relative;
        scrollbar-gutter: stable both-edges;
      }

      * {
        -webkit-tap-highlight-color: transparent;
        font-family: "Manrope", -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", sans-serif !important;
      }

            .navbar {
        position: fixed;
        top: 6px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 100;
        width: calc(100% - 40px);
        max-width: 1160px;
        box-sizing: border-box;
        border-radius: 26px;
        padding: var(--space-5) var(--space-6);
        display: flex;
        flex-direction: column;
        background: var(--navbar-bg);
        border: 1px solid var(--navbar-border);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);
        transition: all 0.5s ease;
      }
      .navbar-inner {
        display: grid;
        grid-template-columns: 1fr minmax(0, auto) 1fr;
        align-items: center;
        gap: var(--space-2);
        width: 100%;
      }
      .navbar-left { display: flex; align-items: center; gap: var(--space-2); min-width: 0; cursor: default; }
      .navbar-left img,
      .navbar-left .navbar-logo {
        transition: transform 0.25s cubic-bezier(0.4, 0, 0.2, 1);
      }
      .navbar-left:hover img,
      .navbar-left:hover .navbar-logo {
        transform: scale(1.08);
      }

      .navbar-right { display: flex; align-items: center; gap: var(--space-2); justify-self: end; min-width: 0; position: relative; }

            .btn-tema {
        background: var(--card-bg);
        border: 1px solid var(--border2);
        border-radius: 50%;
        width: 38px;
        height: 38px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 17px;
        cursor: pointer;
        flex-shrink: 0;
        transition: background 0.2s ease, box-shadow 0.2s ease, transform 0.15s ease;
        box-shadow: 0 2px 10px rgba(0,0,0,0.3);
      }
      .btn-tema:hover {
        background: var(--bg4);
        box-shadow: 0 4px 16px rgba(124, 92, 191,0.25);
      }
      .btn-tema:active { transform: scale(0.96); }
      .btn-tema-subcard { background: var(--card-bg); }
      .btn-tema-linha { width: 32px; height: 32px; font-size: 14px; margin-left: var(--space-2); }
      /* Botão de tema em formato de chave (sol/nuvens no claro, lua/estrelas no escuro) */
      .navbar-tema-toggle {
        background: none; border: none; padding: 0; margin: 0;
        display: inline-flex; align-items: center; justify-content: center;
        cursor: pointer; flex-shrink: 0; border-radius: 999px;
        -webkit-tap-highlight-color: transparent;
      }
      .navbar-tema-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
      .toggle-tema { display: block; overflow: visible; filter: drop-shadow(0 1px 3px rgba(0,0,0,0.25)); }
      .toggle-tema-trilho-escuro { opacity: 0; transition: opacity 0.5s ease; }
      .toggle-tema[data-modo="dark"] .toggle-tema-trilho-escuro { opacity: 1; }
      .toggle-tema-botao {
        transform: translate(3px, 3px);
        transition: transform 0.55s cubic-bezier(0.34, 1.4, 0.64, 1);
      }
      .toggle-tema[data-modo="dark"] .toggle-tema-botao { transform: translate(35px, 3px); }
      .toggle-tema-corte { transform: translate(-22px, 0); transition: transform 0.55s cubic-bezier(0.4, 0, 0.2, 1); }
      .toggle-tema[data-modo="dark"] .toggle-tema-corte { transform: translate(0, 0); }
      .toggle-tema-estrelas polygon, .toggle-tema-estrelas circle,
      .toggle-tema-nuvens, .toggle-tema-nuvem-sol, .toggle-tema-sol, .toggle-tema-sol-raios, .toggle-tema-lua {
        transform-box: fill-box; transform-origin: center;
      }
      .toggle-tema-estrelas polygon, .toggle-tema-estrelas circle {
        opacity: 0; transform: scale(0);
        transition: transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.3s ease;
      }
      .toggle-tema[data-modo="dark"] .toggle-tema-estrelas polygon,
      .toggle-tema[data-modo="dark"] .toggle-tema-estrelas circle { opacity: 1; transform: scale(1); }
      .toggle-tema[data-modo="dark"] .toggle-tema-estrelas .s1 { transition-delay: 0.25s; }
      .toggle-tema[data-modo="dark"] .toggle-tema-estrelas .s2 { transition-delay: 0.35s; }
      .toggle-tema[data-modo="dark"] .toggle-tema-estrelas .s3 { transition-delay: 0.45s; }
      .toggle-tema[data-modo="dark"] .toggle-tema-estrelas .s4 { transition-delay: 0.55s; }

      /* botão: lua no escuro, sol (com nuvem) no claro */
      .toggle-tema-lua { opacity: 0; transition: opacity 0.35s ease; }
      .toggle-tema[data-modo="dark"] .toggle-tema-lua { opacity: 1; transition-delay: 0.1s; }
      .toggle-tema-sol { opacity: 1; transform: scale(1) rotate(0deg); transition: transform 0.6s cubic-bezier(0.34, 1.4, 0.64, 1), opacity 0.35s ease; }
      .toggle-tema[data-modo="dark"] .toggle-tema-sol { opacity: 0; transform: scale(0.4) rotate(-90deg); transition-delay: 0s; }
      .toggle-tema-nuvem-sol, .toggle-tema-nuvens {
        opacity: 1; transform: translateX(0) scale(1);
        transition: transform 0.55s cubic-bezier(0.34, 1.4, 0.64, 1), opacity 0.35s ease;
        filter: drop-shadow(0 1px 1px rgba(40, 60, 140, 0.25));
      }
      .toggle-tema[data-modo="light"] .toggle-tema-nuvem-sol { transition-delay: 0.25s; }
      .toggle-tema[data-modo="light"] .toggle-tema-nuvens { transition-delay: 0.35s; }
      .toggle-tema[data-modo="dark"] .toggle-tema-nuvem-sol { opacity: 0; transform: translateX(6px) scale(0.5); }
      .toggle-tema[data-modo="dark"] .toggle-tema-nuvens { opacity: 0; transform: translateX(-8px) scale(0.6); }

      /* animação só com o mouse em cima */
      @media (hover: hover) {
        .navbar-tema-toggle:hover .toggle-tema[data-modo="dark"] .toggle-tema-estrelas polygon,
        .navbar-tema-toggle:hover .toggle-tema[data-modo="dark"] .toggle-tema-estrelas circle { animation: tema-cintilar 1.4s ease-in-out infinite; transition-delay: 0s; }
        .navbar-tema-toggle:hover .toggle-tema[data-modo="dark"] .toggle-tema-estrelas .s2 { animation-delay: 0.3s; }
        .navbar-tema-toggle:hover .toggle-tema[data-modo="dark"] .toggle-tema-estrelas .s3 { animation-delay: 0.6s; }
        .navbar-tema-toggle:hover .toggle-tema[data-modo="dark"] .toggle-tema-estrelas .s4 { animation-delay: 0.9s; }
        .navbar-tema-toggle:hover .toggle-tema[data-modo="light"] .toggle-tema-sol-raios { animation: tema-girar 6s linear infinite; }
        .navbar-tema-toggle:hover .toggle-tema[data-modo="light"] .toggle-tema-nuvens { animation: tema-flutuar 1.8s ease-in-out infinite; transition-delay: 0s; }
        .navbar-tema-toggle:hover .toggle-tema[data-modo="light"] .toggle-tema-nuvem-sol { animation: tema-flutuar 1.8s ease-in-out 0.4s infinite; transition-delay: 0s; }
      }
      @keyframes tema-cintilar {
        0%, 100% { opacity: 1; transform: scale(1); }
        50%      { opacity: 0.35; transform: scale(0.6); }
      }
      @keyframes tema-flutuar {
        0%, 100% { translate: 0 0; }
        50%      { translate: 0 -1.5px; }
      }
      @keyframes tema-girar { to { transform: rotate(360deg); } }
      .navbar-tema-toggle:active .toggle-tema { transform: scale(0.94); }
      @media (prefers-reduced-motion: reduce) {
        .toggle-tema-botao, .toggle-tema-corte, .toggle-tema-trilho-escuro, .toggle-tema-lua, .toggle-tema-sol,
        .toggle-tema-nuvens, .toggle-tema-nuvem-sol, .toggle-tema-estrelas polygon, .toggle-tema-estrelas circle { transition: none; animation: none !important; }
      }
      /* Animação da troca de tema */
      ::view-transition-old(root),
      ::view-transition-new(root) { animation: none; mix-blend-mode: normal; }
      ::view-transition-old(root) { z-index: 1; }
      ::view-transition-new(root) { z-index: 2; }
      :root.tema-trocando *, :root.tema-trocando *::before, :root.tema-trocando *::after {
        transition: background-color 0.4s ease, color 0.4s ease, border-color 0.4s ease, box-shadow 0.4s ease, fill 0.4s ease, stroke 0.4s ease !important;
      }
      .btn-tema-ativo { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
      .btn-tema-ativo:hover { background: var(--accent); }


            .navbar-search-inline {
        width: 240px;
        min-width: 240px;
        max-width: 240px;
        display: flex;
        align-items: center;
        gap: var(--space-2);
        background: var(--bg3);
        border: 1px solid var(--border2);
        border-radius: 999px;
        padding: 10px var(--space-3);
        transition: border-color 0.15s, box-shadow 0.15s;
      }
      .navbar-search-icon { display: flex; align-items: center; opacity: 0.5; flex-shrink: 0; color: var(--color-value); }
      .navbar-search-inline-input {
        background: transparent;
        border: none;
        outline: none;
        color: var(--color-value);
        font-size: 13px;
        font-family: inherit;
        width: 160px;
        transition: width 0.2s ease;
      }
      .navbar-search-inline-input:focus { width: 200px; }
      .navbar-search-inline-input::placeholder { color: var(--color-label); }

            .navbar-search-box {
        position: absolute;
        top: calc(100% + 10px);
        right: 0;

        width: min(320px, calc(100vw - 24px));
        max-width: calc(100vw - 24px);

        background: var(--navbar-bg);
        border: 1px solid var(--border2);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        border-radius: var(--radius-md);
        overflow: hidden;
        box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);
        z-index: 200;
      }
      .navbar-search-box-desktop {
        left: 0;
        right: auto;
        width: 240px;
        min-width: 240px;
        max-width: 240px;
      }
      .navbar-search-input {
        width: 100%;
        background: transparent;
        border: none;
        color: var(--color-value);
        font-size: 14px;
        padding: var(--space-3) var(--space-4);
        outline: none;
        font-family: inherit;
      }
      .navbar-search-input::placeholder { color: var(--color-label); }
      .navbar-search-box-desktop {
        right: auto;
        left: 0;
        width: 100%;
        min-width: 240px;
      }
      .navbar-search-results {
        display: flex;
        flex-direction: column;
        max-height: 240px;
        overflow-y: auto;
        border-top: none !important;
        padding: 0 6px 6px;
        gap: 2px;
      }
      @supports not selector(::-webkit-scrollbar) {
        .navbar-search-results { scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.18) transparent; }
        :root[data-theme="light"] .navbar-search-results { scrollbar-color: rgba(40, 42, 54, 0.22) transparent; }
      }
      .navbar-search-results::-webkit-scrollbar { width: 4px; }
      .navbar-search-results::-webkit-scrollbar-track { background: transparent; }
      .navbar-search-results::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.18);
        border-radius: 999px;
      }
      .navbar-search-results::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.32); }
      .navbar-search-results::-webkit-scrollbar-button,
      .navbar-search-results::-webkit-scrollbar-button:single-button { display: none; width: 0; height: 0; }
      :root[data-theme="light"] .navbar-search-results::-webkit-scrollbar-thumb { background: rgba(40, 42, 54, 0.22); }
      .navbar-search-results::before,
      .navbar-search-results::after {
        display: none !important;
      }
      .navbar-search-item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 14px;
        background: transparent;
        border: none;
        border-radius: 12px;
        cursor: pointer;
        transition: background 0.15s;
        font-family: inherit;
        text-align: left;
      }
      .navbar-search-item:hover,
      .navbar-search-item.is-ativo { background: rgba(255, 255, 255, 0.08); }
      :root[data-theme="light"] .navbar-search-item:hover,
      :root[data-theme="light"] .navbar-search-item.is-ativo { background: rgba(40, 42, 54, 0.07); }
      .btn-tema svg,
      .navbar-search-icon {
        color: var(--color-value);
      }

      .navbar-logo {
        width: 36px; height: 36px;
        background: var(--accent);
        border-radius: 10px;
        display: flex; align-items: center; justify-content: center;
        font-weight: 800; font-size: 18px; color: var(--on-accent); flex-shrink: 0;
      }
      .navbar-logo-img {
        height: 38px; width: auto; max-width: 130px;
        object-fit: contain; flex-shrink: 0;
      }

            .navbar-nav { display: flex; align-items: center; min-width: 0; }
      .navbar-tabs {
        display: flex;
        align-items: center;
        gap: 2px;
        min-width: 0;
        background: var(--subcard-bg);
        border: 1px solid var(--border2);
        border-radius: var(--radius-pill);
        padding: 4px;
        overflow-x: auto;
        scrollbar-width: none;
      }
      .navbar-tabs::-webkit-scrollbar { display: none; }
      .navbar-tab {
        background: transparent;
        border: none;
        color: var(--color-label);
        font-size: 14px;
        font-weight: 600;
        font-family: inherit;
        white-space: nowrap;
        cursor: pointer;
        padding: 9px 18px;
        border-radius: var(--radius-pill);
        transition: color 0.2s ease, background 0.2s ease;
      }
      .navbar-tab { transition: color 0.2s ease, background 0.2s ease, box-shadow 0.3s ease, transform 0.35s cubic-bezier(0.22, 1, 0.36, 1); }
      @media (hover: hover) {
        .navbar-tab:not(.navbar-tab-ativo):hover {
          color: var(--accent-p);
          background: transparent;
          box-shadow: none;
          transform: scale(1.04);
        }
      }
      /* abas fora dos cards (página Ativos): mesma cor dos cards principais */
      .main > .abas-ativos .navbar-tabs,
      .main > .abas-ativos-mobile .abas-dropdown-btn { background: var(--card-bg); }
      .navbar-tab-ativo {
        background: var(--accent);
        color: var(--on-accent);
      }
      .navbar-tab-ativo:hover { color: var(--on-accent); }

            .abas-ativos-mobile { display: none; width: 100%; justify-content: flex-start; }
      .abas-dropdown-btn {
        display: inline-flex;
        align-items: center;
        gap: var(--space-2);
        max-width: 100%;
        background: var(--subcard-bg);
        border: 1px solid var(--border2);
        border-radius: var(--radius-pill);
        color: var(--color-value);
        font-family: inherit;
        font-size: 14px;
        font-weight: 600;
        padding: 10px 16px;
        cursor: pointer;
        transition: background 0.2s ease, border-color 0.2s ease;
      }
      .abas-dropdown-btn.is-aberto { border-color: var(--accent); }
      .abas-dropdown-btn:active { transform: scale(0.97); }
      .abas-dropdown-texto { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .abas-dropdown-seta { flex-shrink: 0; color: var(--color-label); transition: transform 0.2s ease; }
      .abas-dropdown-btn.is-aberto .abas-dropdown-seta { transform: rotate(180deg); }
      .abas-dropdown-menu { min-width: 170px; max-width: calc(100vw - 24px); }
      .abas-dropdown-divisor { height: 0; border-top: 1px solid var(--border2); margin: var(--space-1) var(--space-2); }
            .abas-ativos { display: flex; max-width: 100%; }
      .abas-ativos .navbar-tabs { max-width: 100%; }
      .navbar-hamburger-wrap { display: none; }

      /* Botão hambúrguer: as 3 linhas viram um X e o botão dá um "pulinho" ao clicar */
      .hamb-icone { overflow: visible; transition: transform 0.45s cubic-bezier(0.34, 1.4, 0.64, 1); }
      .hamb-linha {
        transform-box: fill-box;
        transform-origin: center;
        transition: transform 0.4s cubic-bezier(0.34, 1.2, 0.64, 1), opacity 0.2s ease;
      }
      .navbar-hamburger.is-aberto .hamb-icone { transform: rotate(90deg); }
      .navbar-hamburger.is-aberto .hamb-linha-1 { transform: translateY(6px) rotate(45deg); }
      .navbar-hamburger.is-aberto .hamb-linha-2 { transform: scaleX(0); opacity: 0; }
      .navbar-hamburger.is-aberto .hamb-linha-3 { transform: translateY(-6px) rotate(-45deg); }
      .navbar-hamburger { transition: background 0.2s ease, box-shadow 0.2s ease, transform 0.35s cubic-bezier(0.34, 1.56, 0.64, 1); }
      .navbar-hamburger:active { transform: scale(0.82); }
      .navbar-hamburger.is-aberto { background: rgba(124, 92, 191, 0.14) !important; }
      @media (prefers-reduced-motion: reduce) {
        .hamb-icone, .hamb-linha, .navbar-hamburger { transition: none; }
      }

            .navbar-menu-backdrop {
        position: fixed;
        inset: 0;
        z-index: 499;
        background: transparent;
      }
      .navbar-menu-dropdown {
        position: fixed;
        left: 0;
        right: 0;
        margin-left: auto;
        margin-right: auto;
        z-index: 500;
        width: calc(100% - 40px);
        max-width: 1160px;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 8px;
        border-radius: 26px;
        background: var(--navbar-bg);
        border: 1px solid var(--navbar-border);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35);
      }
      .navbar-menu-overlay-item {
        background: transparent;
        border: none;
        color: var(--color-label);
        font-family: inherit;
        font-size: 15px;
        font-weight: 600;
        text-align: center;
        padding: 13px var(--space-4);
        border-radius: 14px;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
      }
      .navbar-menu-overlay-item:hover { color: var(--color-value); }
      .navbar-menu-overlay-item.is-ativo {
        background: rgba(124, 92, 191, 0.16);
        color: var(--color-value);
      }
      :root[data-theme="light"] .navbar-menu-overlay-item.is-ativo {
        background: rgba(124, 92, 191, 0.14);
      }

      @media (max-width: 1024px) {
        .navbar-tab { padding: 8px 14px; font-size: 13px; }
      }
      @media (max-width: 640px) {
        .navbar .navbar-tabs { display: none; } /* só as abas de páginas da barra viram menu; as abas dos ativos continuam */
        /* abas das classes de ativos e ordenação: seletor suspenso no lugar das abas */
        .abas-ativos-desktop { display: none; }
        .abas-ativos-mobile { display: flex; }
        /* abas das classes: ocupam a largura toda e dividem o espaço igualmente, sem rolagem */
        .abas-classes { width: 100%; }
        .abas-classes .navbar-tabs { width: 100%; overflow: hidden; gap: 2px; padding: 4px; box-sizing: border-box; }
        /* largura proporcional ao texto: palavras longas (Bitcoins, Reserva) ganham mais espaço, e a aba ativa não "aperta" as vizinhas */
        .abas-classes .navbar-tab { flex: 1 1 auto; min-width: 0; padding: 9px clamp(5px, 1.8vw, 10px); font-size: clamp(11.5px, 3.3vw, 13.5px); text-align: center; letter-spacing: -0.01em; }
        .abas-classes .navbar-tab:active { transform: scale(0.96); }
        .navbar-hamburger-wrap { display: block; order: 99; } /* sempre o último, na extremidade direita */
        .navbar-tema-btn { order: 100; } /* à direita de todos os outros botões, inclusive o menu */
      }

            .btn-topo-flutuante {
        position: fixed;
        bottom: 30px;
        right: 30px;
        width: 56px;
        height: 56px;
        border-radius: 50%;
        background: var(--accent);
        color: var(--on-accent);
        border: 1px solid rgba(124, 92, 191, 0.3);
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        opacity: 0;
        pointer-events: none;
        z-index: 99;
      }
      .btn-topo-flutuante-visible {
        opacity: 1;
        pointer-events: auto;
      }
      .btn-topo-flutuante:hover {
        background: var(--accent-h);
        box-shadow: 0 6px 24px rgba(124, 92, 191, 0.45), inset 0 1px 0 rgba(255,255,255,0.2);
        transform: translateY(-2px);
      }
      .btn-topo-flutuante:active {
        transform: scale(0.96);
        box-shadow: 0 2px 8px rgba(124, 92, 191, 0.3);
      }

            .main {
        max-width: 1200px;
        margin: 0 auto;
        padding: 120px var(--space-5) 20px;
        display: flex;
        flex-direction: column;
        --gap-main: var(--space-8);
        gap: var(--gap-main);
      }

            .app-footer {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        text-align: center;
        padding: var(--space-4) 0 0;
        color: var(--color-label);
      }
      .app-footer-linha { font-size: 13px; }
      .app-footer-linha:first-child { opacity: 0.8; }
      .app-footer-linha:last-child { opacity: 0.55; font-size: 12px; }

            .card {
        background: var(--card-bg);
        border-radius: var(--radius-card);
        border: 1px solid var(--border);
        padding: var(--space-5) !important;
        display: flex;
        flex-direction: column;
        gap: var(--space-4) !important;
        box-shadow: var(--shadow-card);
        backface-visibility: hidden;
        perspective: 1000px;
        transform: translate3d(0,0,0);
        will-change: transform;
        transition: background 0.3s ease, border-color 0.3s ease, box-shadow 0.3s ease;
      }
      .card-titulo {
        font-size: 20px;
        font-weight: 700;
        letter-spacing: -0.015em;
        color: var(--color-title);
        display: flex;
        align-items: center;
        gap: var(--space-2);
      }      .card-header { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); flex-wrap: wrap; }

            .subcard {
        background: var(--subcard-bg);
        border-radius: var(--radius-subcard);
        border: 1px solid transparent;
        padding: var(--space-5) !important;
        display: flex;
        flex-direction: column;
        gap: var(--space-1) !important;
        box-shadow: var(--shadow-subcard);
        transition: transform 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease, background 0.3s ease;
        position: relative;
        overflow: hidden;
      }
      .subcard-titulo {
        padding: var(--space-2) var(--space-4) !important;
        border-radius: var(--radius-subcard) !important;
      }

            .campo { display: flex; flex-direction: column; gap: var(--space-1); }
      .campo-titulo {
        font-size: 14px;
        font-weight: 500;
        color: var(--color-label);
        text-rendering: optimizeLegibility;
        -webkit-font-smoothing: antialiased;
      }
      .campo-valor {
        font-size: 31px;
        font-weight: 800;
        letter-spacing: -0.025em;
        line-height: 1.05;
        color: var(--color-value);
        text-rendering: optimizeLegibility;
        -webkit-font-smoothing: antialiased;
        font-variant-numeric: tabular-nums;
      }

            .divisor { margin-top: 15px; height: 0; border-top: 1px solid var(--border2); }

            .hero-valor { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
      .hero-valor-titulo { font-size: 14px; letter-spacing: 0.05em; }
      .hero-valor-valor { line-height: 1; }
            .dropdown-wrap { position: relative; }
      .dropdown-trigger {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        color: var(--text);
      }
      .dropdown-trigger-sub { font-size: 14px; opacity: 0.8; color: var(--text); }
      .dropdown-menu {
        position: absolute;
        top: calc(100% + var(--space-2));
        left: 0;
        z-index: 50;
        background: var(--subcard-bg);
        border: 1px solid var(--border2);
        border-radius: var(--radius-md);
        padding: var(--space-2);
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
        min-width: 130px;
        box-shadow: 0 8px 32px rgba(0,0,0,0.4);
      }
      .dropdown-item {
        background: transparent;
        color: var(--text);
        border: 1px solid transparent;
        border-radius: var(--radius-sm);
        padding: var(--space-3) var(--space-3);
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        text-align: left;
        display: flex;
        align-items: center;
        justify-content: space-between;
        transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
        font-family: inherit;
      }
      .dropdown-item:hover { background: var(--bg4); }
      .dropdown-item:focus-visible {
        outline: 2px solid var(--accent-p);
        outline-offset: 1px;
      }
      .dropdown-item.is-ativo {
        background: var(--accent);
        color: var(--on-accent);
        border-color: rgba(124, 92, 191, 0.4);
        font-weight: 600;
      }

            .dropdown-menu-flutuante {
        position: fixed !important;
        z-index: 9999;
      }

            .ativo-nome-ticker {
        font-size: 20px;
        font-weight: 500;
        color: var(--color-value);
        letter-spacing: 0.05em;
        line-height: 1.1;
      }
      .ativo-nome-texto {
        font-size: 13px;
        color: var(--color-label);
        margin-top: var(--space-1);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      @media (max-width: 640px) {
        .ativo-nome-ticker { font-size: 17px; }
        .ativo-nome-texto  { font-size: 12px; }
      }

      .list-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--space-3);
        --row-pad-x: var(--space-5);
        padding: var(--space-4) var(--row-pad-x);
        position: relative;
        transition: background 0.15s ease;
      }
      .list-row:not(:last-child)::after {
        content: "";
        position: absolute;
        left: var(--row-pad-x);
        right: var(--row-pad-x);
        bottom: 0;
        height: 0;
        border-bottom: 1px solid var(--border2);
        transition: opacity 0.15s ease;
      }
      .list-row-clickable {
        cursor: pointer;
        margin: 0 -10px;
        /* 9px + 1px de borda transparente = 10px, compensa exatamente a margem negativa */
        padding-left: calc(var(--row-pad-x) + 9px);
        padding-right: calc(var(--row-pad-x) + 9px);
        border-radius: var(--radius-subcard);
        border: 1px solid transparent;
        transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
      }
      /* divisória alinhada ao conteúdo (mesmo padding dos outros cards), sem vazar pela margem negativa do hover */
      .list-row-clickable:not(:last-child)::after {
        left: calc(var(--row-pad-x) + 9px);
        right: calc(var(--row-pad-x) + 9px);
      }
      .list-row-clickable:hover {
        background: rgba(255,255,255,0.05);
        border-color: rgba(255,255,255,0.09);
        transform: scale(1.015);
      }
      .list-row-clickable.sem-zoom:hover {
        transform: none;
      }
      :root[data-theme="light"] .list-row-clickable:hover {
        background: rgba(40, 42, 54, 0.035);
        border-color: rgba(40, 42, 54, 0.08);
      }
      .list-row-clickable:hover::after { opacity: 0; }
      .btn-mais-opcoes {
        background: transparent;
        border: none;
        box-shadow: none;
        color: var(--color-value);
        width: 36px;
        height: 36px;
        margin-right: -8px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        transition: opacity 0.15s ease, transform 0.15s ease;
      }
      .btn-mais-opcoes svg { width: 20px; height: 20px; }
      .btn-mais-opcoes { transition: transform 0.2s cubic-bezier(0.22,1,0.36,1); }
      @media (hover: hover) {
        .btn-mais-opcoes:hover { transform: scale(1.18); }
      }
      .btn-mais-opcoes[aria-expanded="true"] { transform: scale(1.18); }
      .btn-mais-opcoes:active { transform: scale(0.9); }
      :root[data-theme="light"] .dropdown-menu,
      :root[data-theme="light"] .menu-lanc { box-shadow: 0 8px 24px rgba(40,42,54,0.12); }
      .menu-lanc-overlay { position: fixed; inset: 0; z-index: 1100; }
      .menu-lanc {
        position: fixed;
        min-width: 150px;
        background: var(--subcard-bg);
        border: 1px solid var(--border2);
        border-radius: 14px;
        padding: 6px;
        box-shadow: 0 10px 30px rgba(0,0,0,0.45);
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .menu-lanc-item {
        display: flex;
        align-items: center;
        gap: var(--space-3);
        width: 100%;
        background: transparent;
        border: none;
        border-radius: 9px;
        padding: 10px 12px;
        font: inherit;
        font-size: 14px;
        font-weight: 500;
        color: var(--color-value);
        cursor: pointer;
        text-align: left;
        transition: background 0.15s ease;
      }
      .menu-lanc-item:hover { background: var(--bg3); }
      .menu-lanc-item-perigo { color: #ff5555; }
      .list-row-left { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
      .list-row-label {
        font-size: 15px;
        font-weight: 500;
        color: var(--color-value);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .list-row-tag {
        font-size: 10px;
        font-weight: 500;
        color: var(--color-label);
        letter-spacing: 0.03em;
      }
      .list-row-right { display: flex; align-items: center; gap: var(--space-2); flex-shrink: 0; }
      .list-row-values { display: flex; flex-direction: column; align-items: flex-end; gap: var(--space-1); }
      .list-row-value {
        font-size: 15px;
        font-weight: 600;
        color: var(--color-value);
        text-align: right;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .list-row-sub {
        font-size: 11px;
        font-weight: 500;
        color: var(--color-label);
        text-align: right;
        white-space: nowrap;
      }
      .list-row-plain {
        --row-pad-x: 0px;
      }
            .list-row-filtrado {
        margin: 0 -10px;
        padding-left: 10px;
        padding-right: 10px;
        border-radius: var(--radius-subcard);
        background: var(--hl-bg, rgba(124, 92, 191, 0.08));
        box-shadow: inset 0 0 0 1px var(--hl-border, rgba(124, 92, 191, 0.5));
      }
      .list-row-filtrado::after {
        display: none !important;
      }
      .ativo-clicavel { cursor: pointer; -webkit-tap-highlight-color: transparent; user-select: none; will-change: transform; }
      @media (hover: hover) {
        .ativo-clicavel:hover {
          background: linear-gradient(135deg, rgba(124, 92, 191,0.12), rgba(124, 92, 191,0.03)), var(--subcard-bg);
          box-shadow: 0 0 22px rgba(124, 92, 191,0.18) !important;
        }
      }
      .ativo-clicavel:active {
        transform: translateY(0) scale(0.97) !important;
        box-shadow: 0 0 12px rgba(124, 92, 191,0.25) !important;
        filter: brightness(0.94);
        transition-duration: 0.08s !important;
      }
      .ativo-clicavel:focus-visible { outline: 2px solid var(--accent-p); outline-offset: 2px; }
      .list-row-chevron {
        color: var(--color-label);
        opacity: 0.55;
        flex-shrink: 0;
      }
      @media (max-width: 640px) {
                .list-row { gap: var(--space-2); --row-pad-x: var(--space-4); }
        .list-row-plain { --row-pad-x: 0px; }
        .list-row-label { font-size: 13px; }
        .list-row-value { font-size: 13px; }
        .list-row-sub { font-size: 10px; }
      }

      .btn-filtro-simples {
        background: var(--card-bg);
        color: var(--color-value);
        border: 1px solid var(--border2);
        padding: var(--space-3);
        font-size: 14px;
        cursor: pointer;
        font-weight: 600;
        white-space: nowrap;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        position: relative;
        border-radius: 999px;
        transition: color 0.2s ease, background 0.2s ease, box-shadow 0.2s ease, border-color 0.2s ease, transform 0.15s ease;
        gap: var(--space-2);
        min-width: 38px;
        min-height: 38px;
        width: auto;
        box-shadow: 0 2px 10px rgba(0,0,0,0.3);
        -webkit-tap-highlight-color: transparent;
      }
      .btn-texto {
        display: inline-flex;
        align-items: center;
        gap: 5px;
      }
      .click-glow {
        animation: glowPulseTexto 0.55s ease-out;
      }
      @keyframes glowPulseTexto {
        0% {
          text-shadow: 0 0 0 rgba(124, 92, 191, 0);
          filter: brightness(1);
        }
        40% {
          text-shadow: 0 0 10px rgba(124, 92, 191, 0.85);
          filter: brightness(1.3);
        }
        100% {
          text-shadow: 0 0 0 rgba(124, 92, 191, 0);
          filter: brightness(1);
        }
      }
      .btn-ver-icon {
        transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        transform: rotate(0deg);
      }
      .btn-ver-icon.is-open {
        transform: rotate(180deg);
      }

      .btn-filtro-simples:hover {
        background: var(--bg4);
        box-shadow: 0 4px 16px rgba(124, 92, 191,0.25);
      }
      .btn-filtro-simples:active {
        transform: scale(0.96);
      }
      .btn-filtro-simples-ativo {
        color: var(--accent-p);
        border-color: var(--accent-p);
        background: rgba(124, 92, 191, 0.15);
      }

      @media (max-width: 640px) {
        .navbar-search-box {
          position: fixed !important;
          top: 90px;
          left: 12px;
          right: auto;
          transform: none;
          width: calc(100vw - 24px);
          max-width: none;
          margin: 0;
          box-sizing: border-box;
          z-index: 9999;
          border-color: var(--border2);
        }
        .navbar-search-input {
          width: 100%;
          box-sizing: border-box;
        }
        
      }
      .filtros-row {
        display: flex;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding-top: 6px;
        padding-bottom: 14px;
        margin-bottom: -10px;
      }
      .filtros-row .btn-filtro-simples {
        padding-left: 18px;
        padding-right: 18px;
      }
      .filtro-botao-mobile { display: none; }
      .filtro-botao-desktop { display: flex; }
      @media (max-width: 640px) {
        .filtro-botao-mobile { display: block; }
        .filtro-botao-desktop { display: none; }
      }

            .ativos-lista { display: flex; flex-direction: column; gap: var(--space-4); }
      @media (min-width: 1200px) {
        .ativos-lista { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: start; }
      }

            .heatmap-grid {
        display: grid;
        grid-template-columns: repeat(6, 1fr);
        gap: var(--space-3);
      }
      @media (max-width: 1024px) { .heatmap-grid { grid-template-columns: repeat(4, 1fr); } }
      @media (max-width: 640px)  { .heatmap-grid { grid-template-columns: repeat(3, 1fr); } }
      @media (max-width: 380px)  { .heatmap-grid { grid-template-columns: repeat(2, 1fr); } }

      .heatmap-cell {
        border-radius: 24px;
        box-sizing: border-box;
        padding: var(--space-3) var(--space-2);
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: var(--space-2);
        cursor: pointer;
        transition: filter 0.2s ease, transform 0.2s cubic-bezier(0.34,1.56,0.64,1), box-shadow 0.2s ease;
        min-height: 90px;
      }
      .heatmap-cell { position: relative; }
      .heatmap-cell > * { position: relative; }
      .heatmap-cell::before {
        content: "";
        position: absolute;
        inset: 0;
        border-radius: inherit;
        background: radial-gradient(circle at 50% 0%, rgba(255,255,255,0.08), rgba(255,255,255,0) 70%);
        opacity: 0;
        transition: opacity 0.25s ease;
        pointer-events: none;
      }
      @media (hover: hover) {
        .heatmap-cell:hover {
          filter: brightness(1.12);
          transform: translateY(-2px);
          box-shadow: 0 0 22px 2px var(--hm-glow);
        }
        .heatmap-cell:hover::before { opacity: 1; }
      }
      .heatmap-cell:active { transform: scale(0.97); }
      .hm-ticker { color: var(--color-value); font-size: 14px; font-weight: 700; letter-spacing: -0.01em; }
      .hm-pct    { color: var(--hm-cor, var(--color-value)); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .hm-brl    { color: var(--color-subtitle); font-size: 14px; font-variant-numeric: tabular-nums; }

      @media (min-width: 1024px) {
        .hm-pct {font-size: 14px !important;}
        .hm-brl {font-size: 16px !important;}
      }

      .grafico-rolavel { width: 100%; }
      .grafico-rolavel-inner { width: 100%; }
      @media (max-width: 640px) {
        .grafico-rolavel {
          overflow-x: auto;
          overflow-y: hidden;
          -webkit-overflow-scrolling: touch;
          overscroll-behavior-x: contain;
          touch-action: pan-x pan-y;
          scrollbar-width: none;
        }
        .grafico-rolavel::-webkit-scrollbar { display: none; }
        .grafico-rolavel-inner { width: max(100%, calc(100% * var(--n-anos, 1) / 8)); } /* 8 anos cabem na tela; acima disso rola */
      }

            .barra-proventos { border-radius: 10px 10px 4px 4px; }
      .barra-proventos-glow { border-radius: 10px 10px 0 0; }

      @media (min-width: 1024px) {
        .barra-proventos { border-radius: 14px 14px 5px 5px; }
        .barra-proventos-glow { border-radius: 14px 14px 0 0; }
      }

      @media (min-width: 1440px) {
        .barra-proventos { border-radius: 18px 18px 6px 6px; }
        .barra-proventos-glow { border-radius: 18px 18px 0 0; }
      }

            .chart-tooltip {
        background: var(--subcard-bg);
        border: 1px solid var(--border2);
        border-radius: 12px;
        padding: 10px 14px;
        font-size: 13px;
      }
      .tooltip-label { color: var(--muted); margin-bottom: var(--space-1); }
      .tooltip-val   { font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; }
      .tooltip-sub   { font-size: 13px; margin-top: 2px; }

            .modal-overlay {
        position: fixed;
        inset: 0;
        background: rgba(0,0,0,0.55);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 1000;
        animation: modalFadeIn 0.2s ease;
        padding: var(--space-4);
      }
      @keyframes modalFadeIn { from { opacity: 0; } to { opacity: 1; } }

      /* ===== Animação padrão dos popups, menus e modais (mesma mola do assistente) ===== */
      :root { --pop-mola: cubic-bezier(0.32, 1.22, 0.42, 1); }
      @keyframes popEntrar { from { transform: scale(0.8) translateY(-8px); } to { transform: none; } }
      @keyframes popOpac   { from { opacity: 0; } to { opacity: 1; } }
      @keyframes popSair   { from { opacity: 1; transform: none; } to { opacity: 0; transform: scale(0.88) translateY(-6px); } }
      @keyframes popSairOpac { from { opacity: 1; } to { opacity: 0; } }

      .navbar-menu-dropdown,
      .navbar-search-box,
      .dropdown-menu,
      .menu-lanc,
      .modal-sheet {
        animation: popEntrar 0.5s var(--pop-mola) both, popOpac 0.2s ease both;
      }
      .navbar-menu-dropdown { transform-origin: top right; }
      .navbar-search-box { transform-origin: top left; }
      .dropdown-menu { transform-origin: top left; }
      .menu-lanc { transform-origin: top right; }
      .modal-sheet { transform-origin: center; animation-name: popEntrarModal, popOpac; }
      @keyframes popEntrarModal { from { transform: scale(0.88) translateY(14px); } to { transform: none; } }

      .navbar-menu-dropdown[data-saindo],
      .navbar-search-box[data-saindo],
      .dropdown-menu[data-saindo],
      .menu-lanc[data-saindo],
      .modal-sheet[data-saindo] {
        animation: popSair 0.2s ease-in forwards;
        pointer-events: none;
      }
      .modal-sheet[data-saindo] { animation-name: popSairModal; }
      @keyframes popSairModal { from { opacity: 1; transform: none; } to { opacity: 0; transform: scale(0.92) translateY(10px); } }
      .modal-overlay[data-saindo] { animation: popSairOpac 0.2s ease forwards; pointer-events: none; }
      .menu-lanc-overlay[data-saindo], .navbar-menu-backdrop[data-saindo] { pointer-events: none; }
      @media (prefers-reduced-motion: reduce) {
        .navbar-menu-dropdown, .navbar-search-box, .dropdown-menu, .menu-lanc, .modal-sheet { animation-duration: 0.01s; }
      }
      .modal-sheet {
        width: 100%;
        max-width: 420px;
        max-height: 80vh;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
        scrollbar-width: none;
        -ms-overflow-style: none;
        background: var(--bg2);
        border: 1px solid var(--border2);
        border-radius: var(--radius-card);
        padding: var(--space-6);
        display: flex;
        flex-direction: column;
        gap: var(--space-4);
        box-shadow: 0 -10px 40px rgba(0,0,0,0.4);
      }
      .modal-sheet::-webkit-scrollbar { display: none; width: 0; height: 0; }
      @media (max-width: 480px) {
        .modal-sheet { padding: var(--space-4); }
      }
      @media (max-width: 640px) {
        .modal-sheet.modal-ativo-detalhe {
          max-width: none;
          height: auto;
          max-height: 100%;
          padding-bottom: var(--space-5);
        }
      }
      .modal-sheet.modal-ativo-detalhe { background: var(--subcard-bg); }
      .modal-header { display: flex; align-items: center; justify-content: space-between; }
      .modal-sheet.modal-ativo-detalhe .modal-header { position: relative; z-index: 2; }
      .modal-titulo { font-size: 18px; font-weight: 600; color: var(--color-title); }
      .modal-fechar {
        background: var(--bg4);
        border: 1px solid var(--border2);
        color: var(--color-label);
        width: 30px; height: 30px;
        border-radius: 50%;
        cursor: pointer;
        display: flex; align-items: center; justify-content: center;
        font-size: 13px;
      }
      .modal-fechar:hover { color: var(--color-value); background: var(--bg3); }

      .meta-linha { width: 100%; display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-2) 0; }
      .meta-linha-topo { display: flex; align-items: baseline; justify-content: flex-start; gap: var(--space-2); }
      .meta-linha-pct { font-size: 34px; font-weight: 800; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; color: var(--color-value); line-height: 1; }
      .meta-linha-sub { font-size: 14px; font-weight: 500; color: var(--color-value); }
      .meta-linha-trilho { width: 100%; height: 8px; border-radius: 999px; background: var(--bar-track); overflow: hidden; }
      .meta-linha-fill { height: 100%; border-radius: 999px; transition: width 0.8s cubic-bezier(0.4,0,0.2,1), background 0.3s ease; }
      .lanc-textos { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .lanc-filtros { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; gap: var(--space-3) var(--space-4); width: 100%; }
      /* abas ocupam o espaço que sobra (quebrando de linha entre si, se preciso); a busca fica fixa no canto direito */
      .lanc-filtros > .apt-filtros { flex: 1 1 0; min-width: 0; }
      .lanc-filtros .apt-busca { flex: 0 0 260px; width: 260px; margin-left: auto; }
      @media (max-width: 560px) {
        .lanc-filtros > .apt-filtros { flex-basis: 100%; }
        .lanc-filtros .apt-busca { flex: 1 1 100%; width: auto; margin-left: 0; }
      }
      .lanc-linha {
        display: grid;
        grid-template-columns: minmax(150px, 1fr) minmax(0, 2fr) auto;
        grid-template-areas: "id dados btn";
        align-items: center;
        column-gap: var(--space-5);
      }
      .lanc-id { grid-area: id; display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
      .lanc-nome { text-align: left; overflow: hidden; text-overflow: ellipsis; }
      .lanc-dados { grid-area: dados; display: grid; gap: var(--space-4); min-width: 0; }
      .lanc-dado { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .lanc-dado-label { font-size: 11px; font-weight: 500; color: var(--color-label); white-space: nowrap; }
      .lanc-dado-valor { font-size: 14px; font-weight: 600; color: var(--color-value); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .lanc-editar { grid-area: btn; flex-shrink: 0; }
      @media (max-width: 640px) {
        /* a lista rola para o lado como um todo: ativo e botão de editar ficam fixos nas pontas */
        .lanc-scroll { overflow-x: auto; overscroll-behavior-x: contain; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
        .lanc-scroll::-webkit-scrollbar { display: none; }
        .lanc-scroll .lista-lancamentos { min-width: max-content; }
        .lanc-linha {
          grid-template-columns: 128px auto auto;
          grid-template-areas: "id dados btn";
          column-gap: var(--space-4);
        }
        .lanc-id { position: sticky; left: 0; z-index: 2; background: var(--card-bg); padding-right: var(--space-2); box-shadow: 8px 0 8px -2px var(--card-bg); }
        .lanc-dados { display: flex; gap: var(--space-5); }
        .lanc-dado { min-width: 84px; }
        .lanc-editar { position: sticky; right: 0; z-index: 2; box-shadow: -8px 0 8px 4px var(--card-bg); }
        .lanc-dado-label { font-size: 10px; }
        .lanc-dado-valor { font-size: 12.5px; }
      }
      .tipo-toggle { display: flex; gap: var(--space-2); }
      .tipo-opcao {
        flex: 1;
        background: var(--bg3);
        border: 1px solid var(--border2);
        color: var(--color-label);
        font-weight: 600;
        font-size: 14px;
        font-family: inherit;
        padding: var(--space-3);
        border-radius: var(--radius-md);
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
      }
      .tipo-opcao-ativa.income { background: rgba(80,250,123,0.16); border-color: #50fa7b; color: var(--text); }
      .tipo-opcao-ativa.expense { background: rgba(255,85,85,0.16); border-color: #ff5555; color: var(--text); }

      .modal-sheet.tipo-despesa .form-input:focus,
      .modal-sheet.tipo-despesa .form-select:focus {
        border-color: #ff5555;
        box-shadow: 0 0 0 2px rgba(255,85,85,0.18);
      }
      .modal-sheet.tipo-despesa .form-select-aberto {
        border-color: #ff5555;
        box-shadow: 0 0 0 2px rgba(255,85,85,0.18);
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%23ff5555' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E");
      }
      .modal-sheet.tipo-despesa .form-botao:not(.form-botao-perigo):not(.form-botao-secundario) {
        background: #ff5555;
        color: #282a36;
      }
      .modal-sheet.tipo-despesa .form-botao:not(.form-botao-perigo):not(.form-botao-secundario):hover {
        background: #ff7a7a;
      }

      .form-grupo { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
      .input-meta-alocacao { width: 84px; text-align: center; }
      .form-input {
        background: var(--bg3);
        border: 1px solid var(--border2);
        border-radius: var(--radius-md);
        padding: var(--space-3) var(--space-4);
        font-size: 15px;
        color: var(--color-value);
        font-family: inherit;
        outline: none;
        width: 100%;
        min-width: 0;
        transition: border-color 0.15s, box-shadow 0.15s;
      }
      .form-input:focus { border-color: var(--accent-p); box-shadow: 0 0 0 2px rgba(124, 92, 191,0.18); }
      .form-input::placeholder { color: var(--color-label); }

      .form-select {
        appearance: none;
        -webkit-appearance: none;
        -moz-appearance: none;
        cursor: pointer;
        padding-right: 40px;
        display: flex;
        align-items: center;
        text-align: left;
        font-size: 15px;
        font-family: inherit;
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%238e8e93' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E");
        background-repeat: no-repeat;
        background-position: right var(--space-4) center;
        background-size: 16px;
        transition: border-color 0.15s, box-shadow 0.15s, background-image 0.15s;
      }
      .form-select-aberto,
      .form-select:focus {
        border-color: var(--accent-p);
        box-shadow: 0 0 0 2px rgba(124, 92, 191,0.15);
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%230d6e68' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E");
      }
      .form-select-aberto { background-position: right var(--space-4) center; transform: none; }
      .form-select option {
        background: var(--bg3);
        color: var(--color-value);
      }

            .dropdown-menu-select {
        padding: var(--space-2);
        max-height: 260px;
        overflow-y: auto;
        scrollbar-width: none;
        -ms-overflow-style: none;
      }
      .dropdown-menu-select::-webkit-scrollbar { display: none; width: 0; height: 0; }
      .dropdown-menu-select { min-width: 0; box-sizing: border-box; }
      .dropdown-menu-anos .dropdown-item { text-align: center; justify-content: center; }
      .dropdown-menu-select .dropdown-item {
        font-size: 15px;
        padding: var(--space-3) var(--space-3);
      }

      .form-botao {
        background: var(--accent);
        color: var(--on-accent);
        border: none;
        border-radius: var(--radius-md);
        padding: var(--space-4);
        font-size: 15px;
        font-weight: 600;
        font-family: inherit;
        cursor: pointer;
        transition: background 0.2s ease, transform 0.15s ease;
      }
      .form-botao:hover { background: var(--accent-h); }
      .form-botao:active { transform: scale(0.98); }
      .form-botao-perigo { background: transparent; border: 1px solid rgba(255,85,85,0.45); color: #ff5555; }
      .form-botao-perigo:hover { background: rgba(255,85,85,0.14); }
      .confirmar-exclusao-acoes { display: flex; gap: var(--space-3); }
      .confirmar-exclusao-acoes .form-botao { flex: 1; min-width: 0; }
      .form-botao-perigo.form-botao-confirmar-exclusao,
      .form-botao-perigo.form-botao-confirmar-exclusao:hover {
        background: rgba(255,85,85,0.2);
        border-color: #ff5555;
        color: var(--text);
      }
      .form-botao-secundario { background: transparent; border: 1px solid var(--border2); color: var(--color-label); }
      .form-botao-secundario:hover { background: var(--bg3); color: var(--color-value); }

            .lista-anos-wrap {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
      }
      .lista-anos-linha {
        display: flex;
        flex-direction: column;
        gap: var(--space-3);
        background: var(--bg3);
        border: 1px solid var(--border2);
        border-radius: var(--radius-md);
        padding: var(--space-4);
        transition: border-color 0.15s ease;
      }
      .lista-anos-linha:focus-within {
        border-color: rgba(124, 92, 191,0.5);
      }
      .lista-anos-linha-header {
        display: flex;
        align-items: flex-end;
        gap: var(--space-3);
      }
      .lista-anos-ano {
        flex: 0 0 auto;
        min-width: 0;
        max-width: 100px;
      }
      .lista-anos-valor {
        flex: 1;
        min-width: 0;
      }
      .bolhas-wrap {
        display: flex;
        justify-content: center;
        /* sem padding inferior: o respiro de baixo vem só do card (igual aos lados) */
        padding: var(--space-2) 0 0;
      }
      .treemap { position: relative; width: 100%; }
      .treemap-bloco {
        position: absolute;
        padding: 4px;
        box-sizing: border-box;
        cursor: pointer;
        animation: blocoEntrar 0.5s cubic-bezier(0.22, 1, 0.36, 1) backwards;
        transition: opacity 0.2s ease;
      }
      .treemap-bloco-in {
        width: 100%;
        height: 100%;
        box-sizing: border-box;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 6px;
        overflow: hidden;
        color: #ffffff;
        transition: filter 0.2s ease;
      }
      @media (hover: hover) { .treemap-bloco:hover .treemap-bloco-in { filter: brightness(1.25); } }
      .treemap-titulo { color: rgba(255,255,255,0.82); font-weight: 700; line-height: 1.25; letter-spacing: 0.06em; text-transform: uppercase; opacity: 0.92; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .treemap-num { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .treemap-pct { font-weight: 800; line-height: 1; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; white-space: nowrap; flex-shrink: 0; }
      .treemap-valor { color: rgba(255,255,255,0.88); font-size: 12px; font-weight: 600; opacity: 0.85; white-space: nowrap; font-variant-numeric: tabular-nums; }
      /* ===== Tooltips dos gráficos: minimalistas ===== */
      .tt-card.treemap-tip { position: absolute; z-index: 10; pointer-events: none; white-space: nowrap; min-width: 190px; }
      .tt-card {
        --tt-pos: #50fa7b; --tt-neg: #ff5555;
        min-width: 150px;
        padding: 10px 13px;
        border-radius: 12px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.35);
        display: flex; flex-direction: column; gap: 6px;
        white-space: nowrap;
      }
      :root[data-theme="light"] .tt-card { --tt-pos: #178a3c; --tt-neg: #c42b2b; box-shadow: 0 8px 22px rgba(40,42,54,0.13); }
      .tt-card .tt-pos { color: var(--tt-pos); font-weight: 700; }
      .tt-card .tt-neg { color: var(--tt-neg); font-weight: 700; }
      .tt-card .tt-neu { color: var(--color-label); }
      .tt-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
      .tt-titulo { font-size: 11px; font-weight: 500; color: var(--color-label); }
      .tt-pilula { font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .tt-valor { font-size: 17px; font-weight: 700; letter-spacing: -0.01em; line-height: 1.15; color: var(--color-value); font-variant-numeric: tabular-nums; }
      .tt-bloco { display: flex; flex-direction: column; gap: 2px; }
      .tt-linha { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; font-size: 11px; }
      .tt-rotulo { color: var(--color-label); font-weight: 400; }
      .tt-dado { color: var(--color-value); font-weight: 600; text-align: right; font-variant-numeric: tabular-nums; }
      .tt-barra { position: relative; height: 3px; border-radius: 999px; background: var(--bar-track); margin-top: 4px; }
      .tt-barra-fill { height: 100%; border-radius: 999px; background: var(--tt-pos); transition: width 0.3s ease; }
      .tt-barra-meta { position: absolute; top: -2px; width: 2px; height: 7px; border-radius: 1px; background: var(--text); opacity: 0.55; transform: translateX(-1px); }
      @media (max-width: 640px) {
        .tt-card.chart-tooltip { padding: 8px 10px; gap: 5px; border-radius: 10px; min-width: 124px; }
        .tt-card.treemap-tip { min-width: 164px; }
        .tt-card .tt-valor { font-size: 15px; }
        .tt-card .tt-linha { font-size: 10px; gap: 10px; }
        .tt-card .tt-titulo, .tt-card .tt-pilula { font-size: 10px; }
      }
      /* ===== Animação de entrada dos cards ===== */
      @keyframes cardEntrar { from { opacity: 0; transform: translateY(18px) scale(0.985); } }
      .main > * { animation: none; }
      .main > *:nth-child(2) { animation-delay: 70ms; }
      .main > *:nth-child(3) { animation-delay: 140ms; }
      .main > *:nth-child(4) { animation-delay: 210ms; }
      .main > *:nth-child(5) { animation-delay: 280ms; }
      .main > *:nth-child(n+6) { animation-delay: 350ms; }
      .ativos-deck > div > .card:nth-child(2) { animation-delay: 120ms; }
      @media (prefers-reduced-motion: reduce) {
        .main > *, .ativos-deck > div > .card { animation: none; }
      }

      /* ===== Animações de entrada dos gráficos ===== */
      @keyframes barraAltura { from { height: 0; } }
      @keyframes barraLargura { from { width: 0; } }
      @keyframes segmentoCresce { from { flex-grow: 0; opacity: 0; } }
      .barra-proventos { animation: barraAltura 0.8s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
      .alocacao-mini-barra-fill { animation: barraLargura 0.9s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
      .barra-be-segmento { animation: segmentoCresce 0.9s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
      @media (prefers-reduced-motion: reduce) {
        .barra-proventos, .alocacao-mini-barra-fill, .barra-be-segmento { animation: none; }
      }
      @keyframes blocoEntrar { from { opacity: 0; transform: scale(0.92); } to { opacity: 1; transform: scale(1); } }
      @media (prefers-reduced-motion: reduce) { .treemap-bloco { animation: none; } }

      /* ===== Ativos por tamanho ===== */
      .apt-filtros { display: flex; flex-wrap: wrap; gap: var(--space-2); }
      .apt-chip {
        font: inherit; font-size: 12px; font-weight: 600;
        padding: 6px 12px; border-radius: var(--radius-pill);
        border: 1px solid var(--border2); background: transparent;
        color: var(--color-label); cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease;
      }
      .apt-chip-ativo { background: var(--accent); color: var(--on-accent); border-color: transparent; }
      /* campo de busca no mesmo estilo dos chips das abas */
      .apt-busca {
        display: flex; align-items: center; gap: var(--space-2);
        width: 100%; box-sizing: border-box;
        height: 48px; min-height: 48px; padding: 0 var(--space-5); border-radius: var(--radius-pill);
        border: 1px solid var(--border2); background: transparent;
        color: var(--color-label); cursor: text;
        transition: border-color 0.15s ease, box-shadow 0.2s ease;
      }
      .apt-busca svg { flex-shrink: 0; }
      .apt-busca input {
        flex: 1; min-width: 0; width: 100%;
        background: transparent; border: none; outline: none;
        font: inherit; font-size: 14px; font-weight: 600;
        color: var(--color-value);
        -webkit-appearance: none; appearance: none;
      }
      .apt-busca input::placeholder { color: var(--color-label); }
      .apt-busca input::-webkit-search-cancel-button { -webkit-appearance: none; display: none; }
      .apt-busca:focus-within { border-color: var(--accent-p); box-shadow: 0 0 0 2px rgba(124, 92, 191, 0.18); color: var(--accent-p); }
      .apt-legenda { font-size: 12px; font-weight: 500; color: var(--color-label); }
      .apt-lista { display: flex; flex-direction: column; gap: var(--space-4); }
      .apt-item { display: flex; align-items: center; gap: var(--space-3); min-width: 0; }
      .apt-rank { width: 18px; flex-shrink: 0; text-align: center; font-size: 12px; font-weight: 600; color: var(--color-label); font-variant-numeric: tabular-nums; }
      .apt-meio { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
      .apt-topo { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
      .apt-ticker { font-size: 14px; font-weight: 600; color: var(--color-value); }
      .apt-classe { font-size: 11px; font-weight: 500; color: var(--color-label); white-space: nowrap; }
      .apt-trilho { height: 6px; border-radius: var(--radius-pill); background: var(--bar-track); overflow: hidden; }
      .apt-fill { display: block; height: 100%; border-radius: var(--radius-pill); background: var(--accent); animation: barraLargura 0.9s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
      .apt-nums { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex-shrink: 0; }
      .apt-pct { font-size: 15px; font-weight: 700; color: var(--color-value); font-variant-numeric: tabular-nums; }
      .apt-valor { font-size: 11px; font-weight: 500; color: var(--color-label); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .apt-mais {
        align-self: center; font: inherit; font-size: 13px; font-weight: 600;
        background: transparent; border: none; color: var(--color-label); cursor: pointer; padding: var(--space-2);
      }
      @media (prefers-reduced-motion: reduce) { .apt-fill { animation: none; } }
      @media (max-width: 640px) { .apt-item { gap: var(--space-2); } .apt-rank { width: 14px; } }
      /* telas pequenas: 3 abas por linha, ocupando toda a largura */
      @media (max-width: 640px) {
        .apt-filtros { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; }
        .apt-filtros .apt-chip { width: 100%; text-align: center; padding: 8px 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      }

      .alocacao-item-compacta {
        position: relative;
      }
      .alocacao-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
        display: inline-block;
      }
      .alocacao-meta-tag {
        white-space: nowrap;
        flex-shrink: 0;
      }
      .alocacao-item-compacta .list-row-right {
        flex-direction: column;
        align-items: flex-end;
        gap: var(--space-1);
      }
      .alocacao-item-compacta .list-row-values {
        flex-direction: row;
        align-items: baseline;
        justify-content: space-between;
        width: 240px;
        gap: var(--space-2);
      }
      .alocacao-item-compacta .list-row-sub {
        text-align: left;
      }
      .alocacao-label-col {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }
      .alocacao-mini-barra {
        position: relative;
        display: block;
        width: 240px;
        flex-shrink: 0;
        height: 6px;
        border-radius: var(--radius-pill);
        background: var(--bar-track);
        overflow: hidden;
      }
      .alocacao-mini-barra-fill {
        display: block;
        height: 100%;
        border-radius: var(--radius-pill);
        transition: width 0.6s cubic-bezier(0.4,0,0.2,1);
      }
      .alocacao-meta-marcador {
        position: absolute;
        top: -2.5px;
        width: 2px;
        height: 11px;
        border-radius: 1px;
        background: var(--text);
        opacity: 0.45;
        transform: translateX(-1px);
      }
      .ativo-nome-ticker-linha {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        min-width: 0;
      }
      .ativo-posicao-classe {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        width: 100%;
        max-width: 180px;
        margin-top: 6px;
      }
      .ativo-posicao-classe-barra {
        flex: 1 1 auto;
        min-width: 0;
        width: auto;
        height: 4px;
      }
      .ativo-posicao-classe-pct {
        font-size: 11px;
        font-weight: 600;
        color: var(--color-label);
        flex-shrink: 0;
      }
      .btn-remover-linha {
        background: rgba(255,85,85,0.14);
        border: 1px solid rgba(138,53,53,0.3);
        color: #ff5555;
        width: 42px;
        height: 42px;
        border-radius: var(--radius-md);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        flex-shrink: 0;
        margin-left: auto;
        transition: background 0.15s ease, border-color 0.15s ease, transform 0.15s ease;
        -webkit-tap-highlight-color: transparent;
      }
      .btn-remover-linha:hover { background: rgba(138,53,53,0.22); border-color: rgba(138,53,53,0.5); }
      .btn-remover-linha:active { transform: scale(0.92); }
      .lista-anos-vazio {
        color: var(--color-label);
        font-size: 14px;
        text-align: center;
        padding: var(--space-4) 0;
      }

            @media (min-width: 860px) {
        .modal-sheet.modal-evolucao {
          max-width: 960px;
        }
        .modal-sheet.modal-evolucao .lista-anos-wrap {
          display: grid;
          grid-template-columns: repeat(4, 1fr);
          align-items: stretch;
        }
        .modal-sheet.modal-evolucao .lista-anos-linha {
          height: 100%;
        }
        .modal-sheet.modal-evolucao .lista-anos-linha-header {
          flex-wrap: wrap;
        }
        .modal-sheet.modal-evolucao .lista-anos-ano {
          max-width: none;
          flex: 1 1 90px;
        }
        .modal-sheet.modal-evolucao .lista-anos-valor {
          flex: 1 1 100%;
        }
      }

            .loading-page {
        height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--bg);
      }
      .loading-box {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 36px;
        width: 300px;
      }
      .loading-box.card {
        background: var(--card-bg);
        border: 1px solid var(--border2);
        border-radius: 24px;
        padding: var(--space-8);
      }
      .loading-logo {
        width: 72px; height: 72px;
        background: var(--accent);
        border-radius: 20px;
        display: flex; align-items: center; justify-content: center;
        font-size: 38px; font-weight: 900; color: var(--on-accent);
      }
      .loading-logo-img {
        height: 82px; width: auto; max-width: 224px;
        object-fit: contain;
      }
      .loading-logo-breathe {
        animation: logoBreathe 2.6s ease-in-out infinite;
      }
      @keyframes logoBreathe {
        0%, 100% { transform: scale(1);    filter: brightness(1)    drop-shadow(0 0 0px rgba(124, 92, 191,0)); }
        50%      { transform: scale(1.07); filter: brightness(1.08) drop-shadow(0 0 16px rgba(124, 92, 191,0.5)); }
      }
      .loading-texto { font-size: 16px; color: var(--color-subtitle); }

            .spinner-wrap { display: flex; justify-content: center; }
      .spinner {
        width: 34px; height: 34px;
        border: 3px solid var(--spinner-track);
        border-top-color: var(--accent-p);
        border-radius: 50%;
        animation: spin 0.8s linear infinite, spinnerGlow 1.6s ease-in-out infinite;
      }
      @keyframes spin { to { transform: rotate(360deg); } }
      @keyframes spinnerGlow {
        0%, 100% { box-shadow: 0 0 0px rgba(124, 92, 191,0); }
        50%       { box-shadow: 0 0 18px 6px rgba(124, 92, 191,0.55); }
      }

            .root::-webkit-scrollbar { width: 6px; }
      .root::-webkit-scrollbar-track { background: transparent; }
      .root::-webkit-scrollbar-thumb { background: var(--border2); border-radius: 3px; }

            @media (max-width: 1024px) {
        .main { padding: 106px 18px 52px; --gap-main: 22px; gap: var(--gap-main); }
        .navbar { width: calc(100% - 36px); max-width: none; }
        .navbar-menu-dropdown { width: calc(100% - 36px); max-width: none; }
        .card { padding: var(--space-5) !important; gap: 14px; }
        .subcard { padding: 18px !important; gap: var(--space-3); }
        .list-row { --row-pad-x: 18px; }
        .list-row-plain { --row-pad-x: 0px; }
        .card-titulo { font-size: 18px; }
        .campo-valor { font-size: 28px; }
        .campo-titulo { font-size: 13px; }
      }

            @media (max-width: 640px) {
        .main { padding: 96px var(--space-3) 40px; --gap-main: var(--space-4); gap: var(--gap-main); }

                .alocacao-mini-barra { width: 130px; }
        .alocacao-item-compacta .list-row-values { width: 130px; }
        .alocacao-item-compacta .list-row-left { min-width: 0; }

                .navbar {
          transform: translateX(-50%);
          width: calc(100% - 24px);
          padding: 18px 14px;
          box-sizing: border-box;
          border-radius: 20px;
        }
        .navbar-menu-dropdown { width: calc(100% - 24px); border-radius: 20px; }
        
        .navbar-logo-img { height: 30px; max-width: 100px; }
        .loading-logo-img { height: 66px; }

                .btn-topo-flutuante { bottom: 18px; right: 14px; width: 50px; height: 50px; }

                .card        { padding: 16px !important; gap: var(--space-3); }
        .card-titulo { font-size: 16px; }
        .card-header { gap: var(--space-2); }

                .subcard { padding: var(--space-4) !important; gap: 10px; }
        .subcard-titulo { padding: var(--space-2) var(--space-3) !important; }

                .campo       { gap: var(--space-1); }
        .campo-valor { font-size: 22px; }
        .campo-titulo { font-size: 12px; }

        .btn-filtro-simples { font-size: 13px; }
        .filtros-row { gap: var(--space-3); }

                .logo-ativo-principal { width: 52px !important; height: 52px !important; }
        .ativo-posicao-classe { max-width: 110px; }
        .chart-tooltip { padding: var(--space-2) 10px; font-size: 11px; }
        .tooltip-val   { font-size: 13px; }
        .tooltip-sub   { font-size: 11px; }

                .heatmap-cell { min-height: 66px; padding: var(--space-2) var(--space-1); border-radius: var(--radius-md); }
        .hm-ticker { font-size: 12px; }
        .hm-pct    { font-size: 11px; }
        .hm-brl    { font-size: 14px; }
      }

            @media (max-width: 400px) {
        .main { padding: 105px 10px 34px; --gap-main: var(--space-4); gap: var(--gap-main); }
        .card        { padding: 13px !important; gap: var(--space-4); }
        .subcard     { padding: 12px !important; gap: var(--space-2); }
        .list-row    { --row-pad-x: 14px; }
        .list-row-plain { --row-pad-x: 0px; }
        .subcard-titulo { padding: var(--space-1) var(--space-3) !important; }
        .campo-valor  { font-size: 19px; }
        .campo-titulo { font-size: 11px; }
        .campo        { gap: var(--space-1); }
        .card-titulo  { font-size: 15px; }
        
        .btn-filtro-simples { font-size: 12px; }
        .heatmap-cell { min-height: 58px; padding: 6px 3px; }
        .logo-ativo-principal { width: 46px !important; height: 46px !important; }
        .chart-tooltip { padding: 6px var(--space-2); font-size: 10px; }
        .tooltip-val   { font-size: 12px; }
        .tooltip-sub   { font-size: 10px; }
        .ativo-posicao-classe { max-width: 88px; margin-top: 4px; }
        .ativo-posicao-classe-barra { height: 3px; }
        .ativo-posicao-classe-pct { font-size: 10px; }
      }

            @media (max-width: 340px) {
        .main    { padding: 78px var(--space-2) var(--space-7); --gap-main: 10px; gap: var(--gap-main); }
        .card    { padding: 11px !important; gap: var(--space-2); }
        .subcard { padding: 8px !important; gap: 6px; }
        .list-row { --row-pad-x: var(--space-3); }
        .list-row-plain { --row-pad-x: 0px; }
        .subcard-titulo { padding: var(--space-1) var(--space-2) !important; }
        .campo-valor  { font-size: 17px; }
        .card-titulo  { font-size: 14px; }
      }

      /* ===== Conteúdo da classe de ativos selecionada ===== */
      .ativos-deck, .ativos-deck > div { display: flex; flex-direction: column; gap: var(--gap-main, var(--space-8)); }

      .card.widget-card { gap: var(--space-4) !important; }
      .sem-card-bloco { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
      /* última linha sem padding inferior: o respiro de baixo vem só do padding do card */
      .lista-lancamentos > .list-row:last-child { padding-bottom: 0; }
      .stat-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
        gap: var(--space-4) var(--space-3);
      }
      .stat-grid.stat-grid-topo { margin-top: var(--space-3); }
      .stat-grid.stat-grid-fixo { grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }
      .stat-linha.stat-linha-unica { flex-wrap: nowrap; gap: 6px; }
      .stat-linha-unica .stat-valor { font-size: 18px; white-space: nowrap; }
      .stat-linha-unica .stat-badge { font-size: 11px; padding: 3px 7px; flex-shrink: 0; }
      .stat-card { gap: var(--space-2) !important; min-width: 0; justify-content: center; }
      .stat-linha { display: flex; align-items: baseline; flex-wrap: wrap; gap: var(--space-2); min-width: 0; }
      .stat-item { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
      .stat-valor {
        font-size: 22px;
        font-weight: 800;
        letter-spacing: -0.02em;
        line-height: 1.1;
        color: var(--color-value);
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .stat-sub { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .stat-badge {
        padding: 3px 9px;
        border-radius: var(--radius-pill);
        font-size: 12px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        background: rgba(80, 250, 123, 0.16);
        color: #50fa7b;
      }
      .stat-badge-neg { background: rgba(255, 85, 85, 0.16); color: #ff5555; }
      :root[data-theme="light"] .stat-badge { background: rgba(23, 138, 60, 0.12); color: #178a3c; }
      :root[data-theme="light"] .stat-badge-neg { background: rgba(214, 58, 58, 0.12); color: #c42b2b; }
      @media (max-width: 640px) {
        .stat-grid, .stat-grid.stat-grid-fixo { grid-template-columns: minmax(0, 1fr); grid-auto-rows: 1fr; }
        .subcard.stat-card { padding-top: 22px !important; padding-bottom: 22px !important; }
        .stat-valor { font-size: 20px; }
        .stat-linha-unica .stat-valor { font-size: 18px; }
      }

      .config-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: var(--space-3);
      }
      .config-grid .list-row-clickable {
        margin: 0;
        padding: var(--space-4) var(--space-4);
        border: 1px solid var(--border2);
      }
      .config-grid .list-row-clickable::after { display: none; }
      @media (max-width: 900px) { .config-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      @media (max-width: 560px) { .config-grid { grid-template-columns: minmax(0, 1fr); } }

      /* ===== Hover padrão dos botões: brilho suave, sem borda ===== */
      @media (hover: hover) {
        .btn-tema:not(.btn-tema-ativo):hover,
        .btn-filtro-simples:not(.btn-filtro-simples-ativo):hover,
        .modal-fechar:hover,
        .menu-lanc-item:not(.menu-lanc-item-perigo):hover,
        .dropdown-item:not(.is-ativo):hover,
        .form-botao-secundario:hover,
        .tipo-opcao:not(.tipo-opcao-ativa):hover {
          background: linear-gradient(135deg, rgba(124, 92, 191,0.12), rgba(124, 92, 191,0.03)), var(--subcard-bg);
          box-shadow: 0 0 22px rgba(124, 92, 191,0.18);
        }
        .tipo-opcao.tipo-opcao-despesa:not(.tipo-opcao-ativa):hover {
          background: linear-gradient(135deg, rgba(192,80,74,0.14), rgba(192,80,74,0.04)), var(--bg3);
          box-shadow: 0 0 22px rgba(192,80,74,0.22);
        }
        .list-row-clickable:hover,
        :root[data-theme="light"] .list-row-clickable:hover,
        .list-row-clickable.sem-zoom:hover {
          background: linear-gradient(135deg, rgba(124, 92, 191,0.12), rgba(124, 92, 191,0.03)), var(--subcard-bg);
          border-color: transparent;
          box-shadow: 0 0 22px rgba(124, 92, 191,0.18);
          transform: none;
        }
        .form-botao:not(.form-botao-perigo):not(.form-botao-secundario):hover {
          box-shadow: 0 0 22px rgba(124, 92, 191,0.3);
        }
        .modal-sheet.tipo-despesa .form-botao:not(.form-botao-perigo):not(.form-botao-secundario):hover {
          box-shadow: 0 0 22px rgba(192,80,74,0.3);
        }
        .form-botao-perigo:hover,
        .menu-lanc-item-perigo:hover {
          box-shadow: 0 0 22px rgba(192,80,74,0.2);
        }
        .menu-lanc-item-perigo:hover { background: rgba(255,85,85,0.14); }
      }
      .list-row-clickable, .dropdown-item, .modal-fechar, .menu-lanc-item, .form-botao-secundario, .form-botao-perigo, .tipo-opcao {
        transition: background 0.2s ease, color 0.2s ease, border-color 0.2s ease, box-shadow 0.3s ease, transform 0.15s ease;
      }

      /* ===== Navbar: pílula das abas, busca e botões transparentes (o glass da barra aparece por trás) ===== */
      @media all {
        .navbar {
          --navbar-ctrl-bg: rgba(255, 255, 255, 0.045);
          --navbar-ctrl-border: rgba(255, 255, 255, 0.09);
        }
        :root[data-theme="light"] .navbar {
          --navbar-ctrl-bg: rgba(255, 255, 255, 0.4);
          --navbar-ctrl-border: rgba(40, 42, 54, 0.09);
        }
        .navbar .navbar-tabs,
        .navbar .navbar-search-inline,
        .navbar .navbar-right .btn-tema:not(.btn-tema-ativo) {
          background: transparent;
          border: 1px solid var(--navbar-ctrl-border);
          box-shadow: none;
        }
      }
      @media (hover: hover) {
        .navbar .navbar-right .btn-tema:not(.btn-tema-ativo):hover {
          background: linear-gradient(135deg, rgba(124, 92, 191,0.14), rgba(124, 92, 191,0.04)), var(--navbar-ctrl-bg);
          box-shadow: 0 0 22px rgba(124, 92, 191,0.18);
        }
      }

      /* ===== Navbar (telas grandes): logo e botões um pouco maiores, sem mudar a altura da barra =====
         A altura da barra é ditada pela pílula das abas (~45px), então 44px cabe sem crescer. */
      @media (min-width: 1025px) {
        .navbar-logo-img { height: 44px; max-width: 150px; }
        .navbar-logo { width: 42px; height: 42px; font-size: 20px; border-radius: 12px; }
        .navbar .navbar-right .btn-tema { width: 44px; height: 44px; }
        .navbar .navbar-right .btn-tema svg { width: 20px; height: 20px; }
      }

      /* caixas de texto: sem borda verde, só um brilho suave ao passar o mouse e ao clicar */
      .navbar .navbar-search-inline { --brilho: 255, 255, 255; }
      :root[data-theme="light"] .navbar .navbar-search-inline { --brilho: 35, 38, 44; }
      .navbar .navbar-search-inline:hover{
        box-shadow: 0 0 14px rgba(var(--brilho), 0.07);
      }
      .navbar .navbar-search-inline:focus-within{
        box-shadow: 0 0 18px rgba(var(--brilho), 0.12);
      }
      .navbar .navbar-search-inline{ transition: box-shadow 0.2s ease; }

      @media (max-width: 640px) { /* 16px evita o zoom automático ao focar no celular */
      }

      /* ═══════════ Visual "notas": claro e escuro, tipografia leve, só o essencial ═══════════ */
      :root {
        --n-bg:          #0b0b0e;
        --n-ink:         #f3f3f6;
        --n-sub:         #9b9ba7;
        --n-faint:       #5f5f6b;
        --n-line:        rgba(255, 255, 255, 0.09);
        --n-accent:      #a07bff;
        --n-accent-soft: rgba(160, 123, 255, 0.14);
        --n-pos:         #5fd3a0;
        --n-neg:         #ff6b6b;
        --n-g1:          #a07bff;
        --n-g2:          #38b6ff;
        --n-g3:          #ff8a4c;
        --n-g4:          #f0434b;
        --n-card:        rgba(255, 255, 255, 0.035);
        /* fundo em degradê: brilhos roxos nos cantos superior direito e inferior esquerdo + tom que escurece de cima para baixo */
        --n-fundo:       radial-gradient(130% 65% at 100% 0%, rgba(160, 123, 255, 0.16) 0%, rgba(160, 123, 255, 0) 62%),
                         radial-gradient(130% 65% at 0% 100%, rgba(160, 123, 255, 0.16) 0%, rgba(160, 123, 255, 0) 62%),
                         linear-gradient(180deg, #15141c 0%, #0b0b0e 45%, #060608 100%);
      }
      :root[data-theme="light"] {
        --n-bg:          #fbfbfa;
        --n-ink:         #16161a;
        --n-sub:         #7f7f89;
        --n-faint:       #b6b6be;
        --n-line:        rgba(22, 22, 26, 0.10);
        --n-accent:      #6d34d6;
        --n-accent-soft: rgba(109, 52, 214, 0.09);
        --n-pos:         #1b8a5a;
        --n-neg:         #d8343a;
        --n-g1:          #7c3aed;
        --n-g2:          #2aa8f0;
        --n-g3:          #ff7a35;
        --n-g4:          #e5232d;
        --n-card:        rgba(22, 22, 26, 0.035);
        --n-fundo:       radial-gradient(130% 65% at 100% 0%, rgba(124, 92, 191, 0.30) 0%, rgba(124, 92, 191, 0) 62%),
                         radial-gradient(130% 65% at 0% 100%, rgba(124, 92, 191, 0.30) 0%, rgba(124, 92, 191, 0) 62%),
                         linear-gradient(180deg, #fbfbfa 0%, #f3f2f4 45%, #e9e7ee 100%);
      }

      html, body, #root,
      :root[data-theme="light"] html, :root[data-theme="light"] body, :root[data-theme="light"] #root { background-color: var(--n-bg); background-image: var(--n-fundo); background-repeat: no-repeat; background-attachment: fixed; }
      .loading-page { background: var(--n-fundo), var(--n-bg); }

      .n-col, .n-col * , .n-rail, .n-rail * {
        font-family: "Source Sans 3", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif !important;
      }
      .n-col { width: 100%; max-width: none; margin: 0 auto; color: var(--n-ink); }
      .n-abas-topo { margin-bottom: -14px; }

      /* seção */
      .n-slide {
        display: flex; flex-direction: column;
        min-height: 0;
        padding: 0;
        scroll-margin-top: 104px;
      }
      /* mesmo espaçamento entre todas as seções, independente do tamanho do conteúdo */
      .n-slide + .n-slide { margin-top: 44px; padding-top: 44px; border-top: 1px solid var(--n-line); } /* divisória entre seções */
      @media (max-width: 640px) { .n-slide + .n-slide { margin-top: 32px; padding-top: 32px; } }
      .n-slide.n-slide-livre { min-height: 0; }
      .n-topo { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 36px; margin-bottom: 14px; }
      .n-rotulo { font-size: 15px; color: var(--n-sub); font-weight: 400; }
      .n-titulo {
        font-size: clamp(30px, 6.4vw, 46px); font-weight: 300; line-height: 1.14; letter-spacing: -0.015em;
        color: var(--n-ink); margin: 0 0 18px; text-wrap: balance;
      }
      .n-corpo { font-size: clamp(17px, 2.7vw, 19px); line-height: 1.5; color: var(--n-sub); font-weight: 400; max-width: 34em; margin: 0 0 28px; text-wrap: pretty; }
      .n-corpo b { font-weight: 500; color: var(--n-ink); }

      .n-destaque { display: flex; flex-direction: column; gap: 4px; margin: 2px 0 16px; }
      .n-grande { font-size: clamp(38px, 11vw, 78px); font-weight: 200; line-height: 1; letter-spacing: -0.03em; color: var(--n-accent); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .n-destaque-rot { font-size: 19px; color: var(--n-accent); font-weight: 400; }

      /* listas: rótulo, ponto, texto, valor */
      .n-lista { display: flex; flex-direction: column; margin: 0 0 22px; }
      .n-linha { display: grid; grid-template-columns: var(--rot-w, 108px) 8px minmax(0, 1fr) auto; align-items: center; column-gap: 14px; min-height: 44px; padding: 9px 0; font-size: 18px; color: var(--n-ink); }
      .n-linha-rot { font-size: 14.5px; color: var(--n-sub); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .n-ponto { width: 7px; height: 7px; border-radius: 50%; background: var(--n-accent); }
      .n-linha-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .n-linha-val { font-size: 15px; color: var(--n-sub); font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }
      .n-resumo { display: flex; flex-wrap: wrap; gap: 20px 48px; margin: 0 0 22px; }
      .n-resumo-item { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .n-resumo-rot { display: inline-flex; align-items: center; gap: 8px; font-size: 14.5px; color: var(--n-sub); white-space: nowrap; }
      .n-resumo-val { font-size: 22px; color: var(--n-ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .n-resumo-pct { font-size: 15px; opacity: .85; margin-left: 8px; }
      @media (max-width: 640px) {
        .n-resumo { flex-direction: column; flex-wrap: nowrap; gap: 18px; }
      }
      .n-mais { align-self: flex-start; background: none; border: 0; padding: 8px 0; margin: -8px 0 20px; font-size: 15px; color: var(--n-accent); cursor: pointer; }
      .n-mais:hover { text-decoration: underline; text-underline-offset: 4px; }
      .n-vazio { font-size: 17px; color: var(--n-sub); padding: 18px 0; }

      /* abas em texto */
      .n-abas { display: flex; gap: 22px; overflow-x: auto; scrollbar-width: none; margin: 0 0 22px; padding: 2px 2px 4px; }
      .n-abas::-webkit-scrollbar { display: none; }
      .n-aba { position: relative; flex-shrink: 0; background: none; border: 0; padding: 6px 0; font-size: 17px; color: var(--n-sub); cursor: pointer; white-space: nowrap; transition: color .2s ease; }
      .n-aba:hover { color: var(--n-ink); }
      .n-aba::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; border-radius: 2px; background: var(--n-accent); transform: scaleX(0); transition: transform .3s cubic-bezier(.22, 1, .36, 1); }
      .n-aba-ativa { color: var(--n-ink); }
      .n-aba-ativa::after { transform: scaleX(1); }

      .n-col .apt-filtros { margin: 0 0 22px; }
      .n-col .apt-chip { font-family: "Manrope", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif !important; }

      /* botões */
      .n-proximo { margin-top: auto; align-self: flex-end; display: inline-flex; align-items: center; gap: 8px; padding: 11px 20px; border-radius: 99px; border: 1px solid var(--n-line); background: transparent; color: var(--n-ink); font-size: 15px; font-weight: 500; cursor: pointer; transition: background .2s ease, border-color .2s ease; }
      .n-proximo:hover { background: var(--n-accent-soft); border-color: transparent; }
      .n-edit { width: 38px; height: 38px; border-radius: 50%; border: 0; background: transparent; color: var(--n-sub); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; transition: color .2s ease, background .2s ease; }
      .n-edit:hover { color: var(--n-accent); background: var(--n-accent-soft); }
      :root:not(#_):not(#_) .n-edit.n-edit-texto { width: auto; height: 42px; gap: 4px; padding: 0 18px 0 12px; font-size: 16px; font-weight: 500; line-height: 1; letter-spacing: 0; }
      .n-edit.n-edit-texto svg { width: 18px; height: 18px; flex: none; display: block; stroke-width: 1.8; }
      .n-edit.n-edit-texto span { display: block; line-height: 1; padding-top: 3px; }
      .n-col button:focus-visible, .n-rail button:focus-visible { outline: 2px solid var(--n-accent); outline-offset: 3px; border-radius: 10px; }

      /* trilho de pontos (progresso das seções) */
      .n-rail { position: fixed; right: 22px; top: 50%; transform: translateY(-50%); z-index: 90; display: flex; flex-direction: column; gap: 10px; }
      .n-rail-dot { position: relative; width: 6px; height: 6px; padding: 0; border: 0; border-radius: 99px; background: var(--n-faint); opacity: .6; cursor: pointer; transition: height .3s cubic-bezier(.22, 1, .36, 1), width .3s cubic-bezier(.22, 1, .36, 1), background .2s ease, opacity .2s ease; }
      .n-rail-dot::before { content: ""; position: absolute; inset: -8px -10px; }
      .n-rail-dot.is-ativo { height: 22px; background: var(--n-accent); opacity: 1; }
      @media (max-width: 860px) {
        .n-rail { right: auto; left: 18px; top: auto; bottom: 24px; transform: none; flex-direction: row; align-items: center; }
        .n-rail-dot.is-ativo { height: 6px; width: 22px; }
      }

      /* gráficos */
      .n-grafico { position: relative; width: 100%; margin: 4px 0 20px; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
      .n-grafico svg { display: block; overflow: visible; }
      .n-tracado { fill: none; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 1; animation: nTraco var(--a-dur) var(--a-ease) backwards; }
      @keyframes nTraco { from { stroke-dashoffset: 1; } }
      .n-eixo { font-size: 12px; fill: var(--n-sub); opacity: .8; }
      .n-colchete { fill: none; stroke: var(--n-accent); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
      .n-colchete-txt { font-size: 13px; fill: var(--n-accent); font-weight: 500; }
      .n-barra { transition: opacity .2s ease; }
      .n-tip { position: absolute; z-index: 5; pointer-events: none; display: flex; flex-direction: column; gap: 1px; padding: 8px 12px; border-radius: 12px; background: linear-gradient(var(--n-card), var(--n-card)), var(--n-bg); border: 1px solid var(--n-line); box-shadow: 0 10px 28px rgba(0, 0, 0, .2); font-size: 13px; color: var(--n-sub); white-space: nowrap; transform: translate(-50%, -100%); }
      .n-tip b { font-size: 17px; font-weight: 500; color: var(--n-ink); }

      /* distribuição, ranking, barras finas */
      .n-dist { display: flex; flex-direction: column; gap: 22px; margin: 0 0 22px; }
      .n-dist-topo { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
      .n-dist-nome, .n-dist-pct { font-size: 20px; color: var(--n-ink); font-weight: 400; font-variant-numeric: tabular-nums; }
      .n-dist-sub { font-size: 14.5px; color: var(--n-sub); margin-top: 1px; }
      .n-mapa { position: relative; width: calc(100% + 10px); margin: 1px -5px 17px; }
      .n-mapa-cel { position: absolute; padding: 5px; box-sizing: border-box; animation: nMapaEntra var(--a-dur) var(--a-ease) backwards; }
      /* Um único degradê (roxo → azul) cobre o mapa inteiro: cada bloco mostra o trecho que fica sob ele. */
      .n-mapa-bloco { height: 100%; box-sizing: border-box; display: flex; flex-direction: column; justify-content: flex-end; gap: 2px; padding: 14px 16px; overflow: hidden; border-radius: 16px; color: var(--n-ink); border: 1px solid color-mix(in srgb, var(--n-g1) 35%, transparent); background-image: linear-gradient(125deg, color-mix(in srgb, var(--n-g1) 62%, transparent), color-mix(in srgb, var(--n-g2) 62%, transparent)); background-size: var(--mw) var(--mh); background-position: calc(var(--bx) * -1) calc(var(--by) * -1); background-origin: border-box; background-repeat: no-repeat; transition: filter .2s ease; }
      @media (hover: hover) { .n-mapa-bloco:hover { filter: brightness(1.14); } }
      .n-mapa-nome { font-size: 20px; line-height: 1.2; font-weight: 400; }
      .n-mapa-pct { font-size: 15px; font-variant-numeric: tabular-nums; color: var(--n-ink); opacity: .85; }
      .n-mapa-sub { font-size: 13px; line-height: 1.3; flex-shrink: 0; color: var(--n-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .n-mapa-nome { overflow-wrap: anywhere; }
      @media (max-width: 560px) {
        .n-mapa-bloco { padding: 11px 12px; }
        .n-mapa-nome { font-size: 17px; }
        .n-mapa-pct { font-size: 14px; }
        .n-mapa-sub { font-size: 12.5px; }
      }
      @keyframes nMapaEntra { from { opacity: 0; transform: scale(.96); } }
      .n-trilho { position: relative; height: 4px; border-radius: 99px; background: var(--n-line); margin-top: 10px; }
      .n-trilho-fill { position: absolute; inset: 0 auto 0 0; border-radius: 99px; background: linear-gradient(90deg, var(--n-g1), var(--n-g2)); animation: nLargura var(--a-dur) var(--a-ease) backwards; }
      @keyframes nLargura { from { width: 0 !important; } }
      .n-trilho-meta { position: absolute; top: -4px; width: 2px; height: 12px; border-radius: 1px; background: var(--n-ink); opacity: .5; }
      .n-trilho-fino { height: 3px; margin-top: 7px; }
      .n-bar2 { display: flex; gap: 4px; height: 6px; margin: 0 0 24px; }
      .n-bar2 span { border-radius: 99px; min-width: 6px; }

      .n-ranking { display: flex; flex-direction: column; gap: 18px; margin: 0 0 20px; }
      .n-rank-item { display: grid; grid-template-columns: 30px minmax(0, 1fr); align-items: center; column-gap: 14px; }
      .n-rank-meio { min-width: 0; }
      .n-rank-topo { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
      .n-rank-topo .n-dist-pct { font-size: 17px; }
      .n-rank-topo { align-items: flex-start; }
      .n-rank-nome { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
      .n-rank-nums { display: flex; flex-direction: column; align-items: flex-end; line-height: 1.25; }
      .n-rank-valor { font-size: 14.5px; color: var(--n-sub); font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }

      /* ativos e lançamentos */
      .n-ativos, .n-lancs { display: flex; flex-direction: column; margin: 0 0 20px; }
      .n-ativo { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; align-items: center; column-gap: 14px; width: 100%; padding: 13px 0; background: none; border: 0; border-top: 1px solid var(--n-line); text-align: left; color: inherit; cursor: pointer; transition: background .3s ease, box-shadow .3s ease; }
      .n-ativos > .n-ativo:first-child { border-top-color: transparent; }
      .n-ativo-estatico { cursor: default; border-top: 0; }
      .n-ativo-nome { display: flex; flex-direction: column; min-width: 0; flex: 1; }
      .n-ativo-tk { font-size: 19px; color: var(--n-ink); line-height: 1.2; }
      .n-ativo-sub { font-size: 14.5px; color: var(--n-sub); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
      .n-ativo-nums { display: flex; flex-direction: column; align-items: flex-end; flex-shrink: 0; }
      .n-ativo-val { font-size: 19px; color: var(--n-ink); font-variant-numeric: tabular-nums; }
      .n-ativo.is-destaque { background: var(--n-accent-soft); box-shadow: -12px 0 0 var(--n-accent-soft), 12px 0 0 var(--n-accent-soft); border-radius: 4px; }
      /* lucros e prejuízos: cardzinhos, 6 por linha */
      .n-minis { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; margin: 0 0 20px; }
      .n-mini { display: flex; flex-direction: column; align-items: center; gap: 6px; min-width: 0; padding: 16px 8px 14px; background: var(--n-card); border: 1px solid var(--n-line); border-radius: 16px; color: inherit; text-align: center; cursor: pointer; transition: border-color .2s ease; }
      .n-mini-tk { font-size: 17px; color: var(--n-ink); line-height: 1.2; margin-top: 4px; }
      .n-mini-pct { font-size: 17px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .n-mini-val { font-size: 13.5px; color: var(--n-sub); font-variant-numeric: tabular-nums; white-space: nowrap; }
      @media (max-width: 1100px) { .n-minis { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
      @media (max-width: 760px) { .n-minis { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
      @media (max-width: 480px) { .n-minis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
      /* ativos em cards: 3 por linha em telas grandes, um abaixo do outro em telas pequenas */
      .n-ativos-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
      .n-ativos-cards .n-ativo,
      .n-ativos-cards > .n-ativo:first-child { border: 1px solid var(--n-line); border-radius: 20px; padding: 24px; background: var(--n-card); transition: border-color .2s ease, background .3s ease, box-shadow .3s ease; }
      .n-ativos-cards .n-ativo { grid-template-columns: 60px minmax(0, 1fr) auto; column-gap: 18px; }
      .n-ativos-cards .n-ativo.is-destaque { background: var(--n-accent-soft); box-shadow: 0 0 0 1px var(--n-accent); border-radius: 20px; }
      @media (max-width: 900px) { .n-ativos-cards { grid-template-columns: minmax(0, 1fr); } }
      @media (hover: hover) { .n-ativo:not(.n-ativo-estatico):hover .n-ativo-tk { color: var(--n-accent); } }

      /* abas + busca na mesma linha; a busca fica fixa à direita com a aparência dos chips das abas */
      .n-abas-linha { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px; margin: 0 0 22px; }
      .n-col .n-abas-linha .apt-filtros { margin: 0; flex: 1 1 auto; min-width: 0; }
      .n-busca-chip { display: flex; align-items: center; gap: 8px; flex: 0 0 220px; width: 220px; margin-left: auto; padding: 6px 14px; border-radius: var(--radius-pill); border: 1px solid var(--border2); background: transparent; color: var(--color-label); cursor: text; transition: border-color .15s ease, color .15s ease; }
      .n-busca-chip svg { flex-shrink: 0; }
      .n-col .n-busca-chip input { flex: 1; min-width: 0; width: 100%; background: none; border: 0; outline: none; font-family: "Manrope", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif !important; font-size: 12px; font-weight: 600; line-height: 16px; color: var(--color-value); }
      .n-busca-chip input::placeholder { color: var(--color-label); }
      .n-busca-chip input::-webkit-search-cancel-button { -webkit-appearance: none; display: none; }
      .n-busca-chip:focus-within { border-color: var(--accent-p); color: var(--accent-p); }
      @media (max-width: 640px) { .n-busca-chip { flex: 1 1 100%; width: auto; margin-left: 0; padding: 8px 14px; } }
      .n-busca { display: flex; align-items: center; gap: 10px; padding: 0 2px 10px; margin: 0 0 6px; border-bottom: 1px solid var(--n-line); color: var(--n-sub); transition: border-color .2s ease; }
      .n-busca:focus-within { border-bottom-color: var(--n-accent); color: var(--n-ink); }
      .n-busca input { flex: 1; min-width: 0; background: none; border: 0; outline: none; font-size: 17px; color: var(--n-ink); }
      .n-busca input::placeholder { color: var(--n-faint); }
      .n-busca input::-webkit-search-cancel-button { -webkit-appearance: none; display: none; }

      .n-lanc { padding: 16px 0; border-top: 1px solid var(--n-line); }
      .n-lancs > .n-lanc:first-child { border-top-color: transparent; }
      .n-lanc-topo { display: flex; align-items: center; gap: 14px; }
      .n-lanc-dados { display: grid; gap: 14px; margin: 12px 0 0 46px; }
      .n-lanc-dado { display: flex; flex-direction: column; min-width: 0; }
      .n-lanc-rot { font-size: 13px; color: var(--n-sub); white-space: nowrap; }
      .n-lanc-val { font-size: 16.5px; color: var(--n-ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
      @media (max-width: 480px) { .n-lanc-dados { margin-left: 0; } }
      /* lançamentos: dados na mesma linha do ícone, ticker e nome */
      .n-lanc-completo .n-lanc-topo .n-ativo-nome { flex: 0 0 220px; }
      .n-lanc-completo .n-lanc-dados { flex: 1; min-width: 0; margin: 0; }
      /* telas estreitas: mesmo layout das telas grandes; a lista inteira arrasta para o lado */
      .n-lancs { overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; -webkit-overflow-scrolling: touch; touch-action: pan-x pan-y; scrollbar-width: thin; scrollbar-color: var(--n-line) transparent; }
      .n-lancs > .n-lanc { flex-shrink: 0; box-sizing: border-box; min-width: 840px; padding-right: 6px; }

      /* ═══ Padrão de todas as animações de entrada: mude aqui para ajustar o programa inteiro ═══ */
      :root { --a-dur: .9s; --a-ease: cubic-bezier(.16, 1, .3, 1); --a-passo: 40ms; }
      @keyframes nEntrar { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
      .n-deck > .n-slide:first-of-type > * { animation: nEntrar var(--a-dur) var(--a-ease) backwards; }
      .n-deck > .n-slide:first-of-type > :nth-child(2) { animation-delay: calc(var(--a-passo) * 1); }
      .n-deck > .n-slide:first-of-type > :nth-child(3) { animation-delay: calc(var(--a-passo) * 2); }
      .n-deck > .n-slide:first-of-type > :nth-child(4) { animation-delay: calc(var(--a-passo) * 3); }
      .n-deck > .n-slide:first-of-type > :nth-child(5) { animation-delay: calc(var(--a-passo) * 4); }
      .n-deck > .n-slide:first-of-type > :nth-child(6) { animation-delay: calc(var(--a-passo) * 5); }
      .n-deck > .n-slide:first-of-type > :nth-child(7) { animation-delay: calc(var(--a-passo) * 6); }
      .n-deck > .n-slide:first-of-type > :nth-child(8) { animation-delay: calc(var(--a-passo) * 7); }
      .n-deck > .n-slide:first-of-type > :nth-child(9) { animation-delay: calc(var(--a-passo) * 8); }
      .n-deck > .n-slide:first-of-type > :nth-child(10) { animation-delay: calc(var(--a-passo) * 9); }
      .n-deck > .n-slide:first-of-type > :nth-child(n+11) { animation-delay: calc(var(--a-passo) * 10); }
      @media (prefers-reduced-motion: reduce) {
        .n-deck > .n-slide:first-of-type > *, .n-tracado, .n-trilho-fill { animation: none; }
      }

      /* ═══════════ Movimento: uma linguagem só (suave, com mola curta), respeitando "reduzir movimento" ═══════════ */
      :root { --n-ease: cubic-bezier(.22, 1, .36, 1); --n-mola: cubic-bezier(.34, 1.4, .64, 1); }

      /* seções abaixo da primeira se revelam ao entrar na tela; o conteúdo entra em sequência */
      .n-slide[data-rev] > * { transition: opacity var(--a-dur) var(--a-ease), transform var(--a-dur) var(--a-ease); }
      .n-slide[data-rev]:not(.is-vis) > * { opacity: 0; transform: translateY(10px); }
      .n-slide[data-rev]:not(.is-vis) * { animation-play-state: paused !important; }
      .n-slide[data-rev].is-vis > :nth-child(2) { transition-delay: calc(var(--a-passo) * 1); }
      .n-slide[data-rev].is-vis > :nth-child(3) { transition-delay: calc(var(--a-passo) * 2); }
      .n-slide[data-rev].is-vis > :nth-child(4) { transition-delay: calc(var(--a-passo) * 3); }
      .n-slide[data-rev].is-vis > :nth-child(5) { transition-delay: calc(var(--a-passo) * 4); }
      .n-slide[data-rev].is-vis > :nth-child(6) { transition-delay: calc(var(--a-passo) * 5); }
      .n-slide[data-rev].is-vis > :nth-child(7) { transition-delay: calc(var(--a-passo) * 6); }
      .n-slide[data-rev].is-vis > :nth-child(8) { transition-delay: calc(var(--a-passo) * 7); }
      .n-slide[data-rev].is-vis > :nth-child(9) { transition-delay: calc(var(--a-passo) * 8); }
      .n-slide[data-rev].is-vis > :nth-child(10) { transition-delay: calc(var(--a-passo) * 9); }
      .n-slide[data-rev].is-vis > :nth-child(n+11) { transition-delay: calc(var(--a-passo) * 10); }

      /* Ativos: a barra de abas fica fora do Deck e entra igual ao restante da página */
      .n-abas-topo { animation: nEntrar var(--a-dur) var(--a-ease) backwards; }
      /* Lançamentos e Finanças: listas se revelam ao rolar, igual às seções abaixo da primeira nas outras páginas */
      .n-deck > .n-slide:first-of-type > .n-revela { animation: none; }
      .n-revela > * { transition: opacity var(--a-dur) var(--a-ease), transform var(--a-dur) var(--a-ease); }
      .n-revela:not(.is-vis) > * { opacity: 0; transform: translateY(10px); }
      .n-revela:not(.is-vis) * { animation-play-state: paused !important; }
      @media (prefers-reduced-motion: reduce) { .n-abas-topo { animation: none; } .n-revela > * { transition: none; } }

      /* itens de lista */
      .n-linha, .n-rank-item, .n-ativos > .n-ativo, .n-lista > .n-ativo, .n-minis > .n-mini, .n-lancs > .n-lanc { animation: nEntrar var(--a-dur) var(--a-ease) backwards; }
      .n-lista > :nth-child(2), .n-ranking > :nth-child(2), .n-ativos > :nth-child(2), .n-minis > :nth-child(2), .n-lancs > :nth-child(2) { animation-delay: calc(var(--a-passo) * 1); }
      .n-lista > :nth-child(3), .n-ranking > :nth-child(3), .n-ativos > :nth-child(3), .n-minis > :nth-child(3), .n-lancs > :nth-child(3) { animation-delay: calc(var(--a-passo) * 2); }
      .n-lista > :nth-child(4), .n-ranking > :nth-child(4), .n-ativos > :nth-child(4), .n-minis > :nth-child(4), .n-lancs > :nth-child(4) { animation-delay: calc(var(--a-passo) * 3); }
      .n-lista > :nth-child(5), .n-ranking > :nth-child(5), .n-ativos > :nth-child(5), .n-minis > :nth-child(5), .n-lancs > :nth-child(5) { animation-delay: calc(var(--a-passo) * 4); }
      .n-lista > :nth-child(6), .n-ranking > :nth-child(6), .n-ativos > :nth-child(6), .n-minis > :nth-child(6), .n-lancs > :nth-child(6) { animation-delay: calc(var(--a-passo) * 5); }
      .n-lista > :nth-child(7), .n-ranking > :nth-child(7), .n-ativos > :nth-child(7), .n-minis > :nth-child(7), .n-lancs > :nth-child(7) { animation-delay: calc(var(--a-passo) * 6); }
      .n-lista > :nth-child(8), .n-ranking > :nth-child(8), .n-ativos > :nth-child(8), .n-minis > :nth-child(8), .n-lancs > :nth-child(8) { animation-delay: calc(var(--a-passo) * 7); }
      .n-lista > :nth-child(9), .n-ranking > :nth-child(9), .n-ativos > :nth-child(9), .n-minis > :nth-child(9), .n-lancs > :nth-child(9) { animation-delay: calc(var(--a-passo) * 8); }
      .n-lista > :nth-child(10), .n-ranking > :nth-child(10), .n-ativos > :nth-child(10), .n-minis > :nth-child(10), .n-lancs > :nth-child(10) { animation-delay: calc(var(--a-passo) * 9); }
      .n-lista > :nth-child(n+11), .n-ranking > :nth-child(n+11), .n-ativos > :nth-child(n+11), .n-minis > :nth-child(n+11), .n-lancs > :nth-child(n+11) { animation-delay: calc(var(--a-passo) * 10); }

      /* gráficos, mapa e barras: mesma duração e curva */
      .n-area { animation: nFade var(--a-dur) var(--a-ease) backwards; }
      @keyframes nFade { from { opacity: 0; } }
      .n-fim { transform-box: fill-box; transform-origin: center; animation: nPonto var(--a-dur) var(--a-ease) backwards; }
      @keyframes nPonto { from { opacity: 0; transform: scale(0); } }
      .n-barra { transform-box: fill-box; transform-origin: 50% 100%; animation: nBarraSobe var(--a-dur) var(--a-ease) backwards; }
      @keyframes nBarraSobe { from { opacity: 0; transform: scaleY(.05); } }
      .n-tip { animation: nTip .18s var(--n-ease); }
      @keyframes nTip { from { opacity: 0; scale: .94; } }

      /* mapa de blocos: entrada em cascata e elevação suave no hover */
      .n-mapa-cel { animation: nMapaEntra var(--a-dur) var(--a-ease) backwards; }
      @keyframes nMapaEntra { from { opacity: 0; transform: translateY(16px) scale(.96); } }
      .n-mapa-bloco { transition: transform .45s var(--n-mola), border-color .25s ease, box-shadow .35s var(--n-ease), filter .3s ease; }
      @media (hover: hover) { .n-mapa-bloco:hover { border-color: color-mix(in srgb, var(--n-accent) 55%, transparent); box-shadow: 0 0 22px color-mix(in srgb, var(--n-accent) 28%, transparent), inset 0 0 18px color-mix(in srgb, var(--n-accent) 8%, transparent); } }
      .n-mapa-bloco:active { transform: scale(.985); transition-duration: .12s; }

      /* cards e botões: resposta ao toque/hover com mola curta */
      .n-ativo, .n-mini, .n-edit, .n-mais, .apt-chip { transition: transform .4s var(--n-mola), border-color .25s ease, background .3s ease, box-shadow .35s var(--n-ease), opacity .25s ease; }
      @media (hover: hover) {
        .n-edit:hover { transform: rotate(-8deg) scale(1.1); }
      }
      /* brilho no hover dos cards de ativos e de lucros/prejuízos (o card não se move).
         "any-hover" também cobre notebooks com tela de toque e mouse. */
      @media (any-hover: hover) {
        .n-col .n-minis > button.n-mini:hover,
        .n-col .n-ativos-cards > button.n-ativo:hover {
          box-shadow: inset 0 0 32px rgba(160, 123, 255, .15) !important;
        }
      }
      .n-mini:active, .n-ativos-cards .n-ativo:active, .n-edit:active, .apt-chip:active { transform: scale(.96); transition-duration: .1s; }

      /* valores: cada caractere sobe com blur, em sequência (mesma animação do Poupei) */
      .n-val { white-space: nowrap; }
      .n-ch { display: inline-block; white-space: pre; animation: nCh .55s var(--a-ease) backwards; animation-delay: calc(var(--k, 0) * 22ms); }
      @keyframes nCh { from { opacity: 0; transform: translateY(.3em); filter: blur(10px); } to { opacity: 1; transform: none; filter: blur(0); } }

      @media (prefers-reduced-motion: reduce) {
        .n-ch { animation: none !important; }
        .n-slide[data-rev] > * { transition: none; opacity: 1 !important; transform: none !important; }
        .n-linha, .n-rank-item, .n-ativos > .n-ativo, .n-lista > .n-ativo, .n-minis > .n-mini, .n-lancs > .n-lanc, .n-area, .n-fim, .n-barra, .n-tip, .n-mapa-cel { animation: none !important; }
        .n-mapa-bloco, .n-ativo, .n-mini, .n-edit, .n-mais, .apt-chip { transition: none; transform: none !important; }
      }

      /* ═══════════ Popups (modais e menus) no mesmo visual das páginas ═══════════ */
      .modal-sheet, .modal-sheet *,
      .dropdown-menu-select, .dropdown-menu-select * {
        font-family: "Source Sans 3", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif !important;
      }
      .modal-sheet, .modal-sheet.modal-ativo-detalhe {
        /* mesma cor dos cards (fundo leve sobre o fundo da página), mas opaca para não vazar o conteúdo de trás */
        background: linear-gradient(var(--n-card), var(--n-card)), var(--n-bg);
        border: 1px solid var(--n-line);
        border-radius: 28px;
        color: var(--n-ink);
        box-shadow: 0 24px 64px rgba(0, 0, 0, .45);
      }
      :root[data-theme="light"] .modal-sheet { box-shadow: 0 24px 64px rgba(22, 22, 26, .16); }
      .modal-titulo { font-size: 26px; font-weight: 300; letter-spacing: -0.01em; color: var(--n-ink); }
      .modal-fechar { background: transparent; border: 0; color: var(--n-sub); width: 34px; height: 34px; font-size: 14px; transition: color .2s ease, background .2s ease; }
      .modal-fechar:hover { color: var(--n-accent); background: var(--n-accent-soft); }

      .modal-sheet .campo-titulo { font-size: 14.5px; font-weight: 400; color: var(--n-sub); }
      .modal-sheet .form-input {
        background: var(--n-card); border: 1px solid var(--n-line); border-radius: 14px;
        color: var(--n-ink); font-size: 17px; font-weight: 400; padding: 13px 16px;
      }
      .modal-sheet .form-input::placeholder { color: var(--n-faint); }
      .modal-sheet .form-input:focus, .modal-sheet .form-select-aberto { border-color: var(--n-accent); box-shadow: none; }
      .modal-sheet .form-botao { background: var(--n-accent); color: #fff; border-radius: 99px; font-size: 16px; font-weight: 500; padding: 14px 18px; }
      .modal-sheet .form-botao:hover { background: var(--n-accent); filter: brightness(1.1); }
      .modal-sheet .form-botao-secundario { background: transparent; border: 1px solid var(--n-line); color: var(--n-sub); }
      .modal-sheet .form-botao-secundario:hover { background: var(--n-accent-soft); color: var(--n-ink); filter: none; box-shadow: none; }
      .modal-sheet .form-botao-perigo { background: transparent; border: 1px solid rgba(255, 85, 85, .45); color: var(--n-neg); }
      .modal-sheet .form-botao-perigo:hover { background: rgba(255, 85, 85, .12); filter: none; }
      .modal-sheet .lista-anos-linha { background: var(--n-card); border: 1px solid var(--n-line); border-radius: 16px; }
      .modal-sheet .lista-anos-linha:focus-within { border-color: var(--n-accent); }
      .modal-sheet .lista-anos-vazio { color: var(--n-sub); }
      .modal-sheet .divisor { border-top-color: var(--n-line); }

      .dropdown-menu-select { background: linear-gradient(var(--n-card), var(--n-card)), var(--n-bg); border: 1px solid var(--n-line); border-radius: 16px; box-shadow: 0 16px 40px rgba(0, 0, 0, .4); }
      .dropdown-menu-select .dropdown-item { color: var(--n-ink); font-size: 16px; border-radius: 10px; }
      .dropdown-menu-select .dropdown-item:hover { background: var(--n-accent-soft); box-shadow: none; }
      .dropdown-menu-select .dropdown-item.is-ativo { background: var(--n-accent-soft); color: var(--n-accent); border-color: transparent; font-weight: 500; }

      /* detalhe do ativo */
      .modal-ativo-detalhe .ativo-nome-ticker { font-size: 28px; font-weight: 300; letter-spacing: 0; color: var(--n-ink); }
      .modal-ativo-detalhe .ativo-nome-texto { font-size: 15px; color: var(--n-sub); }
      .modal-ativo-detalhe .list-row-label { font-size: 16px; font-weight: 400; color: var(--n-sub); }
      .modal-ativo-detalhe .list-row-value { font-size: 18px; font-weight: 400; color: var(--n-ink); }
      .modal-ativo-detalhe .list-row:not(:last-child)::after { border-bottom-color: var(--n-line); }

      /* ═══════════ Barra superior: mesmas cores das páginas, mais transparente ═══════════ */
      .navbar, .navbar-menu-dropdown, .navbar-search-box, .modal-sheet, .modal-sheet.modal-ativo-detalhe, .n-tip {
        background: rgba(11, 11, 14, 0.38);
        border: 1px solid var(--n-line);
        backdrop-filter: blur(22px) saturate(1.4);
        -webkit-backdrop-filter: blur(22px) saturate(1.4);
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
        --navbar-ctrl-border: var(--n-line);
      }
      :root[data-theme="light"] .navbar,
      :root[data-theme="light"] .navbar-menu-dropdown,
      :root[data-theme="light"] .navbar-search-box,
      :root[data-theme="light"] .modal-sheet,
      :root[data-theme="light"] .modal-sheet.modal-ativo-detalhe,
      :root[data-theme="light"] .n-tip {
        background: rgba(251, 251, 250, 0.5);
        box-shadow: 0 8px 32px rgba(22, 22, 26, 0.08);
        --navbar-ctrl-border: var(--n-line);
      }
      .navbar-tab:not(.navbar-tab-ativo) { color: var(--n-sub); }
      /* cantos da busca e dos popups iguais aos da barra */
      .navbar-search-box, .modal-sheet, .modal-sheet.modal-ativo-detalhe { border-radius: 26px; }
      @media (max-width: 640px) { .navbar-search-box, .modal-sheet, .modal-sheet.modal-ativo-detalhe { border-radius: 20px; } }
      /* tooltips dos gráficos: cantos arredondados e texto mais forte, para ler sobre blocos coloridos */
      .n-tip { border-radius: 20px; padding: 10px 16px; color: color-mix(in srgb, var(--n-ink) 84%, transparent); }
      /* telas pequenas: tooltip do mapa no topo do bloco tocado, do mesmo lado dele */
      @media (max-width: 640px) {
        .n-tip.n-tip-mapa { top: var(--tip-topo) !important; width: max-content; }
        .n-tip.n-tip-esq { left: 5px !important; transform: none; }
        .n-tip.n-tip-dir { left: auto !important; right: 5px; transform: none; }
        .n-tip.n-tip-centro { left: 50% !important; transform: translateX(-50%); }
      }
      /* o desfoque do fundo escurecido fica numa camada separada: no próprio overlay ele anularia o desfoque do popup */
      .modal-overlay { backdrop-filter: none; -webkit-backdrop-filter: none; }
      .modal-overlay::before { content: ""; position: absolute; inset: 0; z-index: -1; backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
      :root[data-theme="light"] .modal-overlay { background: rgba(22, 22, 26, 0.18); }

      /* ═══════════ Telas pequenas: popups de edição descem do topo, até o teclado (ou tela cheia) ═══════════ */
      @keyframes topoEntrar { from { transform: translateY(-100%); } to { transform: none; } }
      @keyframes topoSair   { from { transform: none; } to { transform: translateY(-100%); } }
      @media (max-width: 640px) {
        .modal-overlay.modal-overlay-topo {
          padding: 0;
          align-items: stretch;
          justify-content: stretch;
          overflow: hidden;
          /* sem escurecimento nem blur extra no fundo: o popup usa só o fundo/blur da barra superior */
          background: transparent !important;
        }
        .modal-overlay.modal-overlay-topo::before { display: none; }
        :root:not(#_) .modal-sheet.modal-topo {
          max-width: none;
          width: 100%;
          height: 100%;
          max-height: 100%;
          box-sizing: border-box;
          justify-content: flex-start;
          overscroll-behavior: contain;
          padding: max(var(--space-4), env(safe-area-inset-top, 0px)) var(--space-4) max(var(--space-4), env(safe-area-inset-bottom, 0px));
          border: 0 !important;
          border-radius: 0 !important;
          transform-origin: top center;
          animation: topoEntrar 0.38s cubic-bezier(0.22, 1, 0.36, 1) both, popOpac 0.2s ease both;
        }
        :root:not(#_) .modal-sheet.modal-topo {
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
        }
        .modal-sheet.modal-topo > * { flex-shrink: 0; }
        :root:not(#_) .modal-sheet.modal-topo[data-saindo] {
          animation: topoSair 0.22s ease-in forwards;
        }
      }

      /* ═══════════ Botões: todos no padrão das abas (.apt-chip), menos o do tema ═══════════
         ":root:not(#_)" só aumenta a prioridade para valer sobre os estilos antigos de cada botão. */
      /* base (igual à aba inativa) */
      :root:not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .navbar-right .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao) {
        background: transparent; border: 1px solid var(--border2); border-radius: var(--radius-pill);
        color: var(--color-label); box-shadow: none; filter: none; text-decoration: none;
        font-family: "Manrope", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif !important;
        font-size: 12px; font-weight: 600; cursor: pointer;
        transition: background .15s ease, color .15s ease, transform .4s var(--n-mola), opacity .25s ease;
      }
      /* botões de texto: mesmo respiro das abas */
      :root:not(#_) :is(.navbar-tab, .n-mais, .form-botao) { padding: 6px 12px; line-height: 16px; }
      :root:not(#_) .n-mais { margin: 0 0 20px; }
      :root:not(#_) .navbar-menu-overlay-item { padding: 12px; }
      :root:not(#_) .navbar-menu-dropdown { gap: var(--space-2); }
      /* pressionado: mesmo encolhimento das abas */
      :root:not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .navbar-right .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao):active { transform: scale(.96); }
      :root:not(#_) .n-edit:hover:not(:active) { transform: none; }
      /* telas pequenas: botão de fechar dos popups sempre 100% redondo (não encolhe quando o título quebra de linha) */
      @media (max-width: 640px) {
        :root:not(#_) .modal-fechar {
          flex: 0 0 auto; box-sizing: border-box; aspect-ratio: 1 / 1;
          width: 34px; height: 34px; min-width: 34px; min-height: 34px;
          padding: 0; border-radius: 50%; line-height: 1;
          display: inline-flex; align-items: center; justify-content: center;
        }
        :root:not(#_) .modal-header { gap: var(--space-3); }
        :root:not(#_) .modal-lista .ml-x { flex: 0 0 auto; aspect-ratio: 1 / 1; min-width: 32px; border-radius: 50%; }
      }
      /* selecionado ou ação principal (igual à aba ativa) */
      :root:not(#_) :is(.navbar-tab-ativo, .navbar-menu-overlay-item.is-ativo, .btn-tema-ativo, .form-botao:not(.form-botao-secundario):not(.form-botao-perigo), .btn-topo-flutuante) {
        background: var(--accent); color: var(--on-accent); border-color: transparent; box-shadow: none;
      }
      :root:not(#_) .navbar-hamburger.is-aberto { background: var(--accent) !important; color: var(--on-accent); border-color: transparent; }
      /* ações de excluir mantêm o vermelho como alerta */
      :root:not(#_):not(#_) :is(.form-botao-perigo, .btn-remover-linha) { color: var(--n-neg); border-color: rgba(255, 85, 85, .45); }
      /* abas de páginas da barra: soltas, sem a pílula em volta */
      :root:not(#_) .navbar .navbar-tabs { background: transparent; border: 0; padding: 0; gap: var(--space-2); box-shadow: none; }
      @media (prefers-reduced-motion: reduce) {
        :root:not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .n-edit, .n-mais, .form-botao) { transition: none; }
      }

      /* simulador de aporte */
      .n-sim-campo { display: flex; align-items: baseline; gap: 10px; max-width: 420px; padding: 8px 22px; margin: 0 0 28px; background: var(--n-card); border: 1px solid var(--n-line); border-radius: 22px; transition: border-color .25s ease; cursor: text; }
      .n-sim-campo:focus-within { border-color: var(--n-accent); }
      .n-sim-moeda { font-size: 20px; color: var(--n-sub); }
      .n-sim-input { flex: 1; min-width: 0; background: none; border: 0; outline: 0; padding: 0; font: inherit; font-size: clamp(24px, 7vw, 32px); font-weight: 200; letter-spacing: -0.02em; color: var(--n-ink); font-variant-numeric: tabular-nums; }
      .n-sim-input::placeholder { color: var(--n-faint); }
      .n-sim-titulo { margin: 8px 0 6px; padding-top: 26px; border-top: 1px solid var(--n-line); font-size: 14.5px; font-weight: 400; color: var(--n-sub); }
      .n-sim-tabela { display: flex; flex-direction: column; margin: 0 0 18px; }
      .n-sim-lin { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: 16px; padding: 14px 0 16px; }
      .n-sim-lin-nome { display: flex; flex-direction: column; font-size: 18px; line-height: 1.25; color: var(--n-ink); }
      .n-sim-lin-pct { display: flex; flex-direction: column; align-items: flex-end; font-size: 18px; line-height: 1.25; color: var(--n-ink); font-variant-numeric: tabular-nums; }
      .n-sim-lin-antes { font-size: 13.5px; color: var(--n-sub); }
      .n-sim-lin-meta { font-size: 13.5px; color: var(--n-sub); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .n-sim-trilho { grid-column: 1 / -1; margin-top: 12px; }
      .n-sim-trilho .n-trilho-fill { transition: width .5s var(--n-ease); }
      .n-sim-trilho .n-trilho-meta { transition: left .5s var(--n-ease); }
      .n-sim-ativos .n-ativo-estatico + .n-ativo-estatico { border-top: 1px solid var(--n-line); }
      .n-sim-nota { margin: 0 0 8px; font-size: clamp(17px, 2.7vw, 19px); line-height: 1.5; color: var(--n-sub); max-width: 34em; }
      /* finanças */
      .n-fin-lista { display: flex; flex-direction: column; margin: 0 0 20px; }
      .n-fin-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 10px 0; border: 0; border-top: 1px solid var(--n-line); background: none; color: inherit; font: inherit; text-align: left; animation: nEntrar var(--a-dur) var(--a-ease) backwards; animation-delay: calc(var(--i, 0) * 40ms); transition: opacity .15s ease; }
      .n-fin-row:first-child { border-top-color: transparent; }
      .n-fin-nome { flex: 1; min-width: 0; font-size: 19px; color: var(--n-ink); line-height: 1.2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: color .15s ease; }
      .n-fin-val { margin-left: 8px; font-size: 19px; font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; }
      .n-fin-barra { margin: 0 0 14px; }
      .n-fin-barra span { transition: flex-grow .9s cubic-bezier(.2,.8,.2,1) .15s; }
      .n-fin-nota { font-size: clamp(17px, 2.7vw, 19px); line-height: 1.5; color: var(--n-sub); font-weight: 400; max-width: 34em; margin: 0 0 28px; text-wrap: pretty; }
      @media (max-width: 480px) { .n-fin-nome, .n-fin-val { font-size: 17px; } }
      @media (prefers-reduced-motion: reduce) { .n-fin-row { animation: none; } .n-fin-barra span { transition: none; } }
      .modal-sheet .form-botao:disabled { opacity: .4; cursor: not-allowed; }
      .modal-sheet input[type="date"] { color-scheme: dark; }
      :root[data-theme="light"] .modal-sheet input[type="date"] { color-scheme: light; }
      /* ═══════════ Popup de lançamento: mesma aparência dos popups dos ativos; só o alternador e o valor são próprios ═══════════ */
      /* ═══════════ Popups de lista (evolução, rentabilidade, proventos, metas): mesma largura e visual dos demais ═══════════ */
      .modal-sheet.modal-lista { max-width: 420px; }
      .modal-lista .ml-tabela { display: flex; flex-direction: column; }
      .modal-lista .ml-cab, .modal-lista .ml-lin { display: grid; grid-template-columns: var(--cols, 1fr auto); align-items: center; column-gap: 10px; }
      .modal-lista .ml-cab { padding: 0 0 8px; font-size: 14px; color: var(--n-sub); }
      .modal-lista .ml-dir { text-align: right; }
      .modal-lista .ml-corpo { max-height: 46vh; overflow-y: auto; scrollbar-width: none; margin: 0 -6px; padding: 0 6px; }
      .modal-lista .ml-corpo::-webkit-scrollbar { display: none; }
      .modal-lista .ml-lin { padding: 4px 0; border-top: 1px solid var(--n-line); }
      .modal-lista .ml-lin:first-child { border-top-color: transparent; }
      .modal-lista .ml-in { width: 100%; min-width: 0; padding: 10px 10px; border: 1px solid transparent; border-radius: 12px; background: transparent; outline: 0; font: inherit; font-size: 18px; color: var(--n-ink); font-variant-numeric: tabular-nums; transition: background .15s ease, border-color .15s ease; }
      .modal-lista .ml-in::placeholder { color: var(--n-faint); }
      .modal-lista .ml-in:focus { background: var(--n-card); border-color: var(--n-accent); }
      .modal-lista .ml-ano { color: var(--n-sub); padding-left: 0; }
      .modal-lista .ml-x { width: 32px; height: 32px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--n-sub); cursor: pointer; transition: color .15s ease, background .15s ease; }
      .modal-lista .ml-x:hover { color: var(--n-neg); background: rgba(255, 85, 85, .12); }
      .modal-lista .ml-meta { grid-template-columns: 1fr auto; cursor: text; }
      .modal-lista .ml-rot { font-size: 18px; color: var(--n-ink); }
      .modal-lista .ml-pct { display: flex; align-items: center; gap: 2px; }
      .modal-lista .ml-pct .ml-in { width: 84px; }
      .modal-lista .ml-pct i { font-style: normal; font-size: 16px; color: var(--n-sub); width: 18px; }
      .modal-lista .ml-total { display: flex; justify-content: space-between; align-items: baseline; padding: 14px 0 0; margin-top: 4px; border-top: 1px solid var(--n-line); font-size: 15px; transition: color .2s ease; }
      .modal-lista .ml-total b { font-size: 18px; font-weight: 500; }
      .modal-lista .lista-anos-vazio { padding: 18px 0; text-align: center; }
      .modal-lista .ml-corpo.ml-livre { max-height: none; overflow: visible; margin: 0; padding: 0; }
      .modal-lista .ml-form .ml-rot { font-size: 16px; color: var(--n-sub); min-width: 0; }
      .modal-lista .ml-form { column-gap: 12px; }
      .modal-lista .ml-campo { width: 180px; }
      .modal-lista .ml-sel { width: 180px; }
      .modal-lista .ml-sel .form-input { width: 100%; justify-content: flex-end; padding: 10px 30px 10px 10px; border: 1px solid transparent; border-radius: 12px; background-color: transparent; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%238e8e93' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E"); background-repeat: no-repeat; background-size: 14px; background-position: right 8px center; font-size: 18px; box-shadow: none; }
      .modal-lista .ml-sel .form-input:focus, .modal-lista .ml-sel .form-select-aberto { background-color: var(--n-card); border-color: var(--n-accent); box-shadow: none; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%23a07bff' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E"); }
      .modal-lista .ml-nota { font-size: 13.5px; line-height: 1.4; color: var(--n-sub); }
      @media (max-width: 400px) { .modal-lista .ml-campo, .modal-lista .ml-sel { width: 140px; } }
      .modal-lista .form-botao { padding: 18px 18px; }
      .modal-lista .ml-acoes { display: flex; gap: 10px; }
      .modal-transacao .ml-acoes { display: flex; gap: 10px; }
      .modal-transacao .ml-acoes .form-botao { flex: 1 1 0; min-width: 0; margin: 0; white-space: nowrap; }
      :root:not(#_) :is(.modal-transacao, .modal-lista) .form-botao { min-height: 42px; padding: 10px 12px; }
      .modal-lista .ml-acoes .form-botao { flex: 1 1 0; min-width: 0; margin: 0; white-space: nowrap; }
      .modal-sheet.modal-transacao .form-botao { padding: 18px 18px; }
      .modal-transacao .n-seg { position: relative; display: grid; grid-template-columns: 1fr 1fr; padding: 4px; border-radius: 99px; border: 1px solid var(--n-line); background: var(--n-card); }
      .modal-transacao .n-seg-thumb { position: absolute; top: 4px; bottom: 4px; left: 4px; width: calc(50% - 4px); border-radius: 99px; background: var(--n-accent); transition: transform .3s cubic-bezier(.3,.9,.3,1); }
      .modal-transacao .n-seg button { position: relative; padding: 10px 12px; border: 0; background: none; text-align: center; font: inherit; font-size: 16px; font-weight: 500; color: var(--n-sub); cursor: pointer; transition: color .2s ease; }
      .modal-transacao .n-seg button.on { color: #fff; }
      .modal-transacao .n-amt { display: flex; justify-content: center; align-items: baseline; gap: 10px; padding: 6px 0 8px; }
      .modal-transacao .n-amt span { font-size: 22px; font-weight: 300; color: var(--n-sub); }
      .modal-transacao .n-amt input { max-width: 80%; border: 0; outline: 0; background: none; text-align: center; font-size: 52px; font-weight: 300; letter-spacing: -0.02em; line-height: 1.1; color: var(--n-faint); font-variant-numeric: tabular-nums; caret-color: var(--n-accent); padding: 0; }
      .modal-transacao .n-amt input::placeholder { color: var(--n-faint); }
      .modal-transacao .n-amt input.has { color: var(--n-ink); }
      @media (prefers-reduced-motion: reduce) { .modal-transacao .n-seg-thumb { transition: none; } }
      .app-footer { margin-top: var(--space-6); }
      /* troca de página (telas pequenas): avançar entra vindo da direita, voltar entra vindo da esquerda */
      /* só deslocamento lateral, em UM único trecho e sem "overshoot": com o retorno elástico (-5px), páginas pesadas
         (Ativos, Retornos) perdiam os primeiros quadros da animação e o que sobrava era o conteúdo parado à esquerda
         deslizando para a direita, ou seja, parecia entrar pelo lado oposto */
      @keyframes entra-desl-esq { from { opacity: 0; transform: translate3d(70px, 0, 0); } to { opacity: 1; transform: none; } }
      @keyframes entra-desl-dir { from { opacity: 0; transform: translate3d(-70px, 0, 0); } to { opacity: 1; transform: none; } }
      @media (max-width: 768px) {
        .main.pagina-anim-esq { animation: entra-desl-esq .42s cubic-bezier(.22, 1, .36, 1) backwards; }
        .main.pagina-anim-dir { animation: entra-desl-dir .42s cubic-bezier(.22, 1, .36, 1) backwards; }
      }
      @media (prefers-reduced-motion: reduce) { .main.pagina-anim-esq, .main.pagina-anim-dir { animation: none !important; } }
      /* ═══════════ Mesmo hover e clique para todos os demais botões do programa ═══════════ */
      :where(button, [role="button"]) {
        transition: background-color .28s ease, color .28s ease, border-color .28s ease, box-shadow .28s ease, filter .28s ease, opacity .28s ease, scale .32s cubic-bezier(.2, .8, .2, 1);
        -webkit-tap-highlight-color: transparent;
      }
      @media (any-hover: hover) {
        :root:not(#_):not(#_) :is(button, [role="button"]):not(:is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo)):not(:disabled):hover {
          box-shadow: inset 0 0 32px rgba(160, 123, 255, .15) !important;
        }
      }
      :root:not(#_):not(#_) :is(button, [role="button"]):not(:is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo)):not(:disabled):is(:active, .premido) {
        scale: .96;
        filter: brightness(.95);
        box-shadow: inset 0 0 32px rgba(160, 123, 255, .22) !important;
        transition-duration: .12s;
      }
      @media (prefers-reduced-motion: reduce) {
        :root:not(#_):not(#_) :is(button, [role="button"]):not(:is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo)):is(:hover, :active, .premido) { scale: none; }
      }
      /* telas de toque não têm hover: depois do toque o brilho fica um instante e some suave */
      :root:not(#_):not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo).realce:not(:disabled):not(.premido),
      :root:not(#_):not(#_) :is(button, [role="button"]).realce:not(:disabled):not(.premido) {
        box-shadow: inset 0 0 32px rgba(160, 123, 255, .15) !important;
      }
      /* menu em telas pequenas: botões mais estreitos, centralizados */
      @media (max-width: 640px) {
        :root:not(#_):not(#_) .navbar-menu-dropdown .navbar-menu-overlay-item { align-self: center; width: 68%; max-width: 260px; }
      }
      /* ═══════════ Interação unificada: hover e clique suaves em todos os botões ═══════════ */
      :root:not(#_):not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo) {
        transition: background-color .28s ease, color .28s ease, border-color .28s ease, box-shadow .28s ease, filter .28s ease, opacity .28s ease, transform .32s cubic-bezier(.2, .8, .2, 1);
        -webkit-tap-highlight-color: transparent;
      }
      /* hover: mesmo brilho interno dos cards de ativos, só dentro do botão (nada se move nem muda de tamanho) */
      @media (any-hover: hover) {
        :root:not(#_):not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .apt-chip, .n-proximo):not(:disabled):hover {
          box-shadow: inset 0 0 32px rgba(160, 123, 255, .15) !important;
          filter: none;
          transform: none;
        }
      }
      /* clique: encolhe de leve e volta suave ao soltar */
      :root:not(#_):not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo):not(:disabled):is(:active, .premido) {
        transform: scale(.96);
        filter: brightness(.95);
        box-shadow: inset 0 0 32px rgba(160, 123, 255, .22) !important;
        transition-duration: .12s;
      }
      @media (prefers-reduced-motion: reduce) {
        :root:not(#_):not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo) { transition: background-color .01s, color .01s, border-color .01s; }
        :root:not(#_):not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo):hover, :root:not(#_):not(#_) :is(.navbar-tab, .navbar-menu-overlay-item, .navbar-hamburger, .btn-tema, .n-edit, .n-mais, .modal-fechar, .btn-remover-linha, .form-botao, .n-aba, .n-seg button, .ml-x, .btn-topo-flutuante, .n-mini, .n-ativo, .apt-chip, .n-proximo):active { transform: none; }
      }
    `}</style>
  );
}
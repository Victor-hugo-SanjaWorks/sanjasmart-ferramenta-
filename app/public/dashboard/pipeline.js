/* Aba Pipeline: o quadro de leads do funil comercial. Usa STAGES, CRM e os utilitários de app.js. */
const SHADES = ["#10205F", "#1634B8", "#145CFF", "#4C8DFF", "#A9C6FF", "#F5F7FF", "#D93A3A"];
const CANAIS_PADRAO = ["Instagram", "Eventos", "Indicação", "Parceiros", "Orgânico", "Outbound"];
const PRODUTOS_PADRAO = ["Wooden House", "Chalés", "Quitinetes", "Projetos Especiais"];
const LEADS_URL = "/api/crm/pipeline-comercial/leads";

async function enviar(metodo, caminho, corpo) {
  const res = await fetch(LEADS_URL + caminho, { method: metodo, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo || {}) });
  const r = await res.json().catch(() => ({}));
  if (!res.ok || !r.ok) throw new Error(res.status === 401 ? "Sessão expirada. Entre no painel novamente." : r.erro || "Não foi possível salvar.");
  lastPayload = "";
  await load();
  return r;
}
const tentar = (metodo, caminho, corpo) => enviar(metodo, caminho, corpo).catch(e => aviso("Não salvou", esc(e.message)));
const rotaLead = (id, sufixo = "") => "/" + encodeURIComponent(id) + sufixo;
const ativos = () => CRM.leads.filter(l => !l.lost);
const diasNaEtapa = l => Math.max(0, Math.round((Date.now() - l.history[l.history.length - 1].at) / DAY));
const quando = t => new Date(t).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "");
const etapaMaxima = () => (HAS_SB ? SB : WON);

function cartao(l) {
  const dias = diasNaEtapa(l), notas = l.notes.length;
  const local = !l.origem ? "" : hasGeo(l) ? `<small class="gl">${esc(l.origem)}</small>` : `<small class="gl bad">${esc(l.origem)} · não reconhecido</small>`;
  return `<div class="kc" draggable="true" tabindex="0" data-id="${esc(l.id)}"><button class="kx" data-x aria-label="Descartar lead" title="Descartar lead (sai do quadro e dos indicadores)">×</button>
    <b>${esc(l.name)}</b><div class="vl">${brl(l.value)}</div><small>${esc([l.channel, l.product].filter(Boolean).join(" · "))}</small><small>${esc(l.action || "Sem próxima ação")}</small>${l.phone ? `<small>${esc(l.phone)}</small>` : ""}${local}
    ${notas ? `<small>${notas} ${notas > 1 ? "notas" : "nota"} · última ${quando(l.notes[0].at)}</small>` : ""}
    <div class="ft"><span class="tag ${dias > 14 ? "warn" : ""}">${dias} d na etapa</span><span class="mv"><button data-mv="-1" aria-label="Voltar etapa">‹</button> <button data-mv="1" aria-label="Avançar etapa">›</button></span></div></div>`;
}

function renderPipeline() {
  const todos = ativos(), soma = a => a.reduce((n, l) => n + l.value, 0);
  const abertos = todos.filter(l => l.stage < WON), ganhos = todos.filter(l => l.stage === WON), parados = todos.filter(l => l.stage === SB);
  $("kstrip").innerHTML = [["Pipeline aberto", brl(soma(abertos)), abertos.length + " leads"], ["Contrato (fechado)", brl(soma(ganhos)), ganhos.length + " contratos"], ["Standby", brl(soma(parados)), parados.length + " leads"], ["Leads ativos", String(todos.length), "no quadro"]]
    .map(a => `<div><small>${a[0]}</small><b>${a[1]}</b><span>${a[2]}</span></div>`).join("");
  const rolagem = $("kanban").scrollLeft;
  $("kanban").innerHTML = STAGES.slice(0, etapaMaxima() + 1).map((nome, i) => {
    const doEstagio = todos.filter(l => l.stage === i).sort((a, b) => b.value - a.value);
    return `<div class="kcol" data-s="${i}"><div class="kh"><b><span><i style="background:${SHADES[i] || "#8B93A7"}"></i>${esc(nome)}</span><span>${doEstagio.length}</span></b>${brl(soma(doEstagio))}</div>${doEstagio.map(cartao).join("")}</div>`;
  }).join("");
  $("kanban").scrollLeft = rolagem;
  $("emptyPipe").style.display = !lastPayload || CRM.leads.length ? "none" : "block";
}

const mover = (id, etapa) => {
  const l = CRM.leads.find(x => x.id === id);
  if (l && etapa >= 0 && etapa <= etapaMaxima() && etapa !== l.stage) tentar("PUT", rotaLead(id, "/etapa"), { stage: etapa });
};

let desfazerTimer;
async function descartar(id) {
  const l = CRM.leads.find(x => x.id === id);
  try { await enviar("PUT", rotaLead(id, "/arquivado")); } catch (e) { return aviso("Não salvou", esc(e.message)); }
  $("toast").innerHTML = `<span>${esc(l.name)} descartado</span><button id="desfazer">Desfazer</button>`;
  $("toast").style.display = "flex";
  $("desfazer").onclick = () => { $("toast").style.display = "none"; tentar("PUT", rotaLead(id, "/arquivado"), { ligado: false }); };
  clearTimeout(desfazerTimer);
  desfazerTimer = setTimeout(() => { $("toast").style.display = "none"; }, 8000);
}

const opcoes = (id, lista, atual) => `<select id="${id}">${lista.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(atual) ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
const dataCampo = t => t ? new Date(t).toLocaleDateString("en-CA") : "";
const listaNotas = notas => notas.map(n => `<div class="nota"><small>${new Date(n.at).toLocaleDateString("pt-BR")} ${new Date(n.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</small>${esc(n.text)}</div>`).join("");

function abrirLead(id) {
  const l = CRM.leads.find(x => x.id === id) || { name: "", value: "", stage: 0, channel: CANAIS_PADRAO[0], product: PRODUTOS_PADRAO[0], action: "", actionDate: null, origem: "", phone: "", notes: [], history: [] };
  const uniao = (padrao, usados, atual) => [...new Set([...padrao, ...usados, atual].filter(Boolean))].map(v => [v, v]);
  const loc = parseLoc(l.origem || "") || { city: l.origem || "", uf: "" };
  const hist = l.history.map(h => `${esc(STAGES[h.s])} · ${new Date(h.at).toLocaleDateString("pt-BR")}`).join(" → ");
  modal(`<h3>${id ? "Editar lead" : "Novo lead"}</h3><label for="fName">Nome / cliente</label><input id="fName" value="${esc(l.name)}" autocomplete="off">
    <label for="fTel">Telefone do cliente</label><input id="fTel" type="tel" inputmode="tel" value="${esc(l.phone)}" placeholder="(11) 91234-5678" autocomplete="off">
    <div class="g2"><div><label for="fVal">VGV (R$)</label><input id="fVal" type="number" min="0" step="any" value="${l.value}"></div><div><label for="fStage">Etapa</label>${opcoes("fStage", STAGES.slice(0, etapaMaxima() + 1).map((s, i) => [i, s]), l.stage)}</div></div>
    <div class="g2"><div><label for="fChan">Canal</label>${opcoes("fChan", [["", "Não informado"], ...uniao(CANAIS_PADRAO, CHANNELS.filter(c => c !== "Não informado"), l.channel === "Não informado" ? "" : l.channel)], l.channel)}</div><div><label for="fProd">Produto</label>${opcoes("fProd", [["", "Não informado"], ...uniao(PRODUTOS_PADRAO, PRODUCTS, l.product)], l.product)}</div></div>
    <div class="g2"><div><label for="fAct">Próxima ação</label><input id="fAct" value="${esc(l.action)}"></div><div><label for="fDate">Data</label><input id="fDate" type="date" value="${dataCampo(l.actionDate)}"></div></div>
    <label for="fCity">Origem geográfica do lead</label><div class="g2">${opcoes("fUf", [["", "UF"], ...[...UFS].sort().map(u => [u, u])], loc.uf)}<input id="fCity" value="${esc(loc.city)}" placeholder="Cidade" autocomplete="off"></div><div id="geoHint" class="geohint"></div>
    ${id ? `<label for="fNota">Notas e tratativas</label><textarea id="fNota" rows="3" placeholder="Registre a tratativa com o cliente…"></textarea><button class="btn ghost" id="fAnotar">Registrar nota</button><div id="fNotas">${listaNotas(l.notes)}</div>` : ""}
    ${hist ? `<div class="hist">${hist}</div>` : ""}<p id="fErr" class="geohint bad" role="alert"></p>
    <div class="acts"><button class="btn" id="fSave">Salvar</button><button class="btn ghost" id="fCancel">Cancelar</button>${id ? `<button class="btn ghost" id="fLost">${l.lost ? "Reativar lead" : "Marcar como perdido"}</button>` : ""}</div>`);

  const origem = () => { const c = $("fCity").value.trim(), u = $("fUf").value; return c && u ? `${c}/${u}` : c; };
  const conferir = () => {
    const v = origem(), g = v ? geocode(v) : null, h = $("geoHint");
    h.textContent = !g ? "Opcional. Sem localização, o lead não aparece no mapa SEO." : g.status === "ok" ? `✓ ${g.city}/${g.uf} reconhecido` : g.msg;
    h.className = "geohint" + (!g ? "" : g.status === "ok" ? " ok" : " bad");
  };
  $("fCity").oninput = conferir; $("fUf").onchange = conferir; conferir();
  const falhar = e => { $("fErr").textContent = e.message; };
  $("fCancel").onclick = closeModal;
  $("fSave").onclick = async () => {
    const dados = { name: $("fName").value, value: +$("fVal").value, stage: +$("fStage").value, channel: $("fChan").value, product: $("fProd").value, action: $("fAct").value, actionDate: $("fDate").value, origem: origem(), telefone: $("fTel").value };
    $("fSave").disabled = true;
    try {
      if (id && $("fNota").value.trim()) await enviar("POST", rotaLead(id, "/notas"), { text: $("fNota").value });
      await enviar(id ? "PUT" : "POST", id ? rotaLead(id) : "", dados);
      closeModal();
    } catch (e) { falhar(e); $("fSave").disabled = false; }
  };
  if (!id) return;
  $("fAnotar").onclick = async () => {
    $("fAnotar").disabled = true;
    try {
      await enviar("POST", rotaLead(id, "/notas"), { text: $("fNota").value });
      $("fNota").value = ""; $("fErr").textContent = "";
      $("fNotas").innerHTML = listaNotas(CRM.leads.find(x => x.id === id).notes);
    } catch (e) { falhar(e); }
    $("fAnotar").disabled = false;
  };
  $("fLost").onclick = async () => { try { await enviar("PUT", rotaLead(id, "/perdido"), l.lost ? { ligado: false } : undefined); closeModal(); } catch (e) { falhar(e); } };
}

function abrirPerdidos() {
  const L = CRM.leads.filter(l => l.lost);
  modal(`<h3>Leads perdidos</h3><div class="mlist">${L.length ? L.map(l => `<div><b>${esc(l.name)}</b><small>${brl(l.value)} · ${esc(STAGES[l.stage])} · ${new Date(l.lostAt).toLocaleDateString("pt-BR")}</small><button class="btn ghost" data-voltar="${esc(l.id)}">Reativar</button></div>`).join("") : "<p class='note'>Nenhum lead perdido.</p>"}</div><div class="acts"><button class="btn ghost" id="pFechar">Fechar</button></div>`);
  $("pFechar").onclick = closeModal;
  $("modalBox").querySelectorAll("[data-voltar]").forEach(b => b.onclick = async () => { await tentar("PUT", rotaLead(b.dataset.voltar, "/perdido"), { ligado: false }); abrirPerdidos(); });
}

$("kanban").addEventListener("click", e => {
  const c = e.target.closest(".kc"); if (!c) return;
  if (e.target.closest("[data-x]")) return descartar(c.dataset.id);
  const mv = e.target.closest("[data-mv]");
  if (mv) return mover(c.dataset.id, CRM.leads.find(x => x.id === c.dataset.id).stage + +mv.dataset.mv);
  abrirLead(c.dataset.id);
});
$("kanban").addEventListener("keydown", e => { if (e.key === "Enter" && e.target.classList.contains("kc")) abrirLead(e.target.dataset.id); });
let arrastado = null;
$("kanban").addEventListener("dragstart", e => { const c = e.target.closest(".kc"); if (!c) return; arrastado = c.dataset.id; e.dataTransfer.setData("text/plain", arrastado); c.classList.add("drag"); });
$("kanban").addEventListener("dragend", () => { arrastado = null; document.querySelectorAll(".kc.drag,.kcol.over").forEach(x => x.classList.remove("drag", "over")); });
$("kanban").addEventListener("dragover", e => { const col = e.target.closest(".kcol"); if (!col || !arrastado) return; e.preventDefault(); document.querySelectorAll(".kcol.over").forEach(x => x !== col && x.classList.remove("over")); col.classList.add("over"); });
$("kanban").addEventListener("drop", e => { const col = e.target.closest(".kcol"); if (!col || !arrastado) return; e.preventDefault(); mover(arrastado, +col.dataset.s); });
const semAcento = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const soDigitos = t => String(t || "").replace(/\D/g, "");
/** Acha o lead pelo nome ou telefone, inclusive os perdidos (que não aparecem em nenhuma coluna). */
function buscarLeads(termo) {
  const q = semAcento(termo).trim(), d = soDigitos(termo);
  if (!q) return [];
  return CRM.leads.filter(l => semAcento(l.name).includes(q) || (d.length >= 3 && soDigitos(l.phone).includes(d)))
    .sort((a, b) => a.lost - b.lost || semAcento(a.name).indexOf(q) - semAcento(b.name).indexOf(q) || a.name.localeCompare(b.name, "pt-BR")).slice(0, 8);
}
function mostrarBusca() {
  const termo = $("buscaLead").value, achados = buscarLeads(termo), res = $("buscaRes");
  res.style.display = termo.trim() ? "block" : "none";
  res.innerHTML = achados.length ? achados.map(l => `<button type="button" data-lead="${esc(l.id)}"><b>${esc(l.name)}</b><small>${l.lost ? "Perdido · última etapa: " + esc(STAGES[l.stage]) : esc(STAGES[l.stage])} · ${brl(l.value)}${l.phone ? " · " + esc(l.phone) : ""}</small></button>`).join("") : `<p class="note">Nenhum lead encontrado.</p>`;
}
function irParaLead(id) {
  $("buscaRes").style.display = "none";
  const l = CRM.leads.find(x => x.id === id);
  if (!l) return;
  if (l.lost) return abrirLead(id);
  const c = [...$("kanban").querySelectorAll(".kc")].find(x => x.dataset.id === id);
  if (!c) return;
  c.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
  c.classList.remove("achado"); void c.offsetWidth; c.classList.add("achado");
  setTimeout(() => c.classList.remove("achado"), 3000);
}
$("buscaLead").oninput = mostrarBusca;
$("buscaLead").onfocus = mostrarBusca;
$("buscaLead").onkeydown = e => {
  if (e.key === "Escape") { $("buscaLead").value = ""; mostrarBusca(); }
  if (e.key === "Enter") { const p = buscarLeads($("buscaLead").value)[0]; if (p) irParaLead(p.id); }
};
$("buscaRes").onclick = e => { const b = e.target.closest("[data-lead]"); if (b) irParaLead(b.dataset.lead); };
document.addEventListener("click", e => { if (!e.target.closest(".busca")) $("buscaRes").style.display = "none"; });
$("novoLead").onclick = () => abrirLead();
$("perdidosBtn").onclick = abrirPerdidos;

if (new URLSearchParams(location.search).get("tela") === "pipeline") showPage("pipe");
/* As duas abas do painel (Dashboard e Pipeline) são iframes: recarrega quando esta volta a aparecer. */
new IntersectionObserver(e => { if (e[0].isIntersecting) load(); }).observe(document.body);

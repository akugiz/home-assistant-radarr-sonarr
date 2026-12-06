const fields = {radarr:"Show Radarr movies", sonarr:"Show Sonarr TV shows", queue:"Show queue", history:"Show recent history"};
const limitLabels = {max_movies:"Maximum movies (0 = all)", max_shows:"Maximum TV shows (0 = all)"};
const filters = {
  activity:"Activity", missing:"Missing (monitored)", optional:"Missing (unmonitored)",
  unreleased:"Unreleased", queued:"Queued", downloaded:"Downloaded (monitored)",
  unmonitored:"Downloaded (unmonitored)",
};
const events = {
  grabbed:"Sent to download client", downloadFolderImported:"Imported", movieFolderImported:"Imported",
  seriesFolderImported:"Imported", importBlocked:"Import blocked", importPending:"Waiting to import",
  failedPending:"Failure pending", downloadFailed:"Download failed", downloadIgnored:"Download ignored",
  movieFileDeleted:"Movie file deleted", episodeFileDeleted:"Episode file deleted",
  movieFileRenamed:"Movie file renamed", episodeFileRenamed:"Episode file renamed",
};
function label(value) {
  return events[value] || (value ? value[0].toUpperCase() + value.slice(1) : "Unknown");
}

function add(parent, tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

function titleStatus(items) {
  const queue = items.find(row => row.section === "queue");
  if (queue) {
    if (queue.state === "importBlocked" || ["error", "warning"].includes(queue.severity))
      return ["attention", label(queue.state === "importBlocked" ? queue.state : queue.severity)];
    return ["queued", "Queued · " + label(queue.state)];
  }
  const item = items[0];
  const monitored = item.monitored === true ? " (monitored)" : item.monitored === false ? " (unmonitored)" : "";
  if (item.has_file === true) return [item.monitored === false ? "unmonitored" : "downloaded", "Downloaded" + monitored];
  if (item.released === false) return ["unreleased", "Unreleased"];
  if (item.has_file === false) return [item.monitored === false ? "optional" : "missing", "Missing" + monitored];
  if (["movieFolderImported","seriesFolderImported","downloadFolderImported"].includes(item.state))
    return ["downloaded", "Imported"];
  return ["unknown", label(item.state)];
}

function drawTitle(parent, items, key, expanded, focusedKey) {
  const item = items[0];
  const box = add(parent,"details");
  box.dataset.key = key;
  box.open = expanded.has(key);
  const heading = add(box,"summary");
  heading.className = "heading";
  const poster = items.find(row => row.poster)?.poster;
  if (poster) {
    const img = add(heading,"img");
    img.alt = ""; img.loading = "lazy"; img.referrerPolicy = "no-referrer";
    img.onerror = () => img.remove();
    img.src = poster;
  }
  const caption = add(heading,"span");
  add(caption,"strong",item.title);
  const [kind, status] = titleStatus(items);
  const episode = items.find(row => row.section === "queue")?.episode || item.episode;
  add(caption,"small",episode ? episode + " · " + status : status);
  heading.classList.add(kind);
  if (key === focusedKey) heading.focus({preventScroll:true});
  for (const row of items) {
    const event = add(box,"div");
    event.className = "event";
    const text = [row.episode, label(row.state)].filter(Boolean);
    if (row.percent != null) text.push(row.percent + "%");
    if (row.eta) text.push(row.eta + " left");
    add(event,"span",text.join(" · "));
    if (row.date) add(event,"small",new Date(row.date).toLocaleString());
    if (row.percent != null) {
      const bar = add(event,"progress");
      bar.max = 100; bar.value = row.percent; bar.setAttribute("aria-label","Download progress");
    }
    if (row.messages?.length || ["error","warning"].includes(row.severity))
      add(event,"small",row.messages?.join(" · ") || label(row.severity)).className = "warning";
  }
  return box;
}

class MediaActivityCard extends HTMLElement {
  constructor() {
    super();
    this.filter = "activity";
    this.attachShadow({mode:"open"});
  }
  static getStubConfig() { return {title:"Media activity", radarr:true, sonarr:true, queue:true, history:true, max_movies:0, max_shows:0}; }
  static getConfigForm() {
    return {schema:[{name:"title",selector:{text:{}}}, ...Object.keys(fields).map(name => ({
      name, default:true, selector:{boolean:{}},
    })), ...Object.keys(limitLabels).map(name => ({
      name, default:0, selector:{number:{min:0, max:1000, step:1, mode:"box"}},
    }))], computeLabel:field => limitLabels[field.name] || fields[field.name] || "Card title"};
  }
  setConfig(config) {
    this.config = {...MediaActivityCard.getStubConfig(), ...config};
    this.version = (this.version || 0) + 1;
    this.data = null;
    this.error = "";
    this.render();
    this.start();
  }
  set hass(value) { this._hass = value; if (!this.timer) this.start(); }
  connectedCallback() { this.start(); }
  disconnectedCallback() { clearInterval(this.timer); this.timer = null; }
  start() {
    if (!this.isConnected || !this.config || !this._hass) return;
    if (!this.timer) this.timer = setInterval(() => this.refresh(), 30000);
    this.refresh();
  }
  async refresh() {
    if (this.busy || !this.isConnected) return;
    const apps = ["radarr","sonarr"].filter(k => this.config[k]);
    const sections = this.filter === "activity" ? ["queue","history"].filter(k => this.config[k]) : ["library"];
    if (!apps.length || !sections.length) {
      this.error = "Select a service and a section in the card editor.";
      this.render();
      return;
    }
    const version = this.version;
    this.busy = true;
    try {
      const result = await this._hass.callWS({type:"radarr_sonarr_activity/activity", apps, sections});
      if (version === this.version) { this.data = result; this.error = ""; }
    } catch (error) {
      if (version === this.version) this.error = error.message || "Could not load activity.";
    } finally {
      this.busy = false;
      if (version !== this.version) this.refresh();
      else this.render();
    }
  }
  searchButton(parent, server, movie, app) {
    if (!Number.isInteger(movie.media_id)) return;
    const button = add(parent,"button","Interactive search");
    button.className = "search-releases";
    button.type = "button";
    button.onclick = () => this.searchReleases(server, movie, app);
  }

  async searchReleases(server, movie, app = "radarr") {
    if (this.shadowRoot.querySelector("dialog[open]")) return;
    const dialog = add(this.shadowRoot,"dialog");
    dialog.setAttribute("aria-label", "Interactive search · " + movie.title);
    const head = add(dialog,"header");
    add(head,"strong","Interactive search · " + movie.title);
    const close = add(head,"button","Close");
    close.onclick = () => dialog.close();
    dialog.addEventListener("close", () => { dialog.remove(); this.render(); }, {once:true});
    const service = app === "sonarr" ? "Sonarr" : "Radarr";
    const message = add(dialog,"p",app === "sonarr" ? "Loading episodes…" : "Searching Radarr indexers…");
    message.setAttribute("role","status");
    dialog.showModal();
    try {
      let request = {type:"radarr_sonarr_activity/movie_releases", server_id:server, movie_id:movie.media_id};
      if (app === "sonarr") {
        request = {type:"radarr_sonarr_activity/sonarr_search", server_id:server, series_id:movie.media_id};
        const episodes = await this._hass.callWS(request);
        if (!dialog.open || !dialog.isConnected) return;
        if (!episodes.length) { message.textContent = "Sonarr has no episodes for this series."; return; }
        message.textContent = "Choose an episode";
        const picker = add(dialog,"div");
        const select = add(picker,"select");
        select.setAttribute("aria-label","Episode");
        for (const ep of episodes) {
          const code = "S" + String(ep.seasonNumber).padStart(2,"0") + "E" + String(ep.episodeNumber).padStart(2,"0");
          const option = add(select,"option",code + " · " + (ep.title || "Untitled"));
          option.value = ep.id;
          if (movie.episode === code || movie.episodes?.[0] === code) option.selected = true;
        }
        const search = add(picker,"button","Search releases");
        search.type = "button";
        const chosen = await new Promise(resolve => {
          search.onclick = () => resolve(select.selectedOptions[0]);
          dialog.addEventListener("close", () => resolve(null), {once:true});
        });
        if (!chosen || !dialog.open) return;
        request.episode_id = Number(chosen.value);
        head.querySelector("strong").textContent += " · " + chosen.textContent;
        picker.remove();
        message.textContent = "Searching Sonarr indexers…";
      }
      const releases = await this._hass.callWS(request);
      if (!dialog.open || !dialog.isConnected) return;
      if (!releases.length) { message.textContent = "No releases found."; return; }
      const indexerName = release => release.indexer || "Unknown indexer";
      const names = [...new Set(releases.map(indexerName))].sort((a,b) => a.localeCompare(b));
      const selected = new Set();
      const indexers = add(dialog,"div");
      indexers.className = "filters";
      indexers.setAttribute("role","group");
      indexers.setAttribute("aria-label","Filter by indexer");
      const indexerButtons = new Map();
      for (const name of [null, ...names]) {
        const button = add(indexers,"button",name ?? "All indexers");
        button.type = "button";
        indexerButtons.set(name,button);
        button.onclick = () => {
          if (name === null) selected.clear();
          else if (selected.has(name)) selected.delete(name);
          else selected.add(name);
          update();
        };
      }
      const filter = add(dialog,"input");
      filter.type = "search"; filter.placeholder = "Filter by title, language, quality or indexer";
      filter.setAttribute("aria-label",filter.placeholder);
      const table = add(dialog,"table");
      const heading = add(add(table,"thead"),"tr");
      const sortKeys = {Age:"ageHours", Size:"size", "Seeders / leeches":"seeders"};
      let sortKey = null;
      let descending = true;
      const sortHeaders = [];
      for (const column of ["Release","Indexer","Age","Size","Seeders / leeches","Language","Quality","Status"]) {
        const key = sortKeys[column];
        const cell = add(heading,"th",key ? "" : column);
        if (!key) continue;
        const button = add(cell,"button",column);
        button.type = "button";
        sortHeaders.push({key, column, cell, button});
        button.onclick = () => {
          descending = sortKey === key ? !descending : true;
          sortKey = key;
          update();
        };
      }
      const canGrab = this._hass.user?.is_admin;
      if (canGrab) add(heading,"th","Download");
      const body = add(table,"tbody");
      const update = () => {
        body.replaceChildren();
        const query = filter.value.trim().toLowerCase();
        for (const [name, button] of indexerButtons) {
          button.setAttribute("aria-pressed", String(name === null ? !selected.size : selected.has(name)));
        }
        for (const {key, column, cell, button} of sortHeaders) {
          const active = sortKey === key;
          cell.setAttribute("aria-sort",active ? (descending ? "descending" : "ascending") : "none");
          button.textContent = column + (active ? (descending ? " ↓" : " ↑") : " ↕");
        }
        const matches = releases.filter(r =>
          (!selected.size || selected.has(indexerName(r))) &&
          [r.title, r.indexer, r.languages.join(", "), r.quality].join(" ").toLowerCase().includes(query)
        );
        if (sortKey) matches.sort((a,b) => {
          const x = a[sortKey], y = b[sortKey];
          const hasX = Number.isFinite(x) && x >= 0, hasY = Number.isFinite(y) && y >= 0;
          if (!hasX || !hasY) return Number(hasY) - Number(hasX);
          return descending ? y - x : x - y;
        });
        for (const r of matches) {
          const langs = r.languages.join(", ");
          const row = add(body,"tr");
          add(row,"td",(r.fullSeason ? "Season pack · " : "") + (r.title || "Unknown release"));
          for (const value of [r.indexer, Number.isFinite(r.ageHours) ? Math.floor(r.ageHours) + "h" : null,
            Number.isFinite(r.size) ? (r.size / 1024**3).toFixed(2) + " GiB" : null,
            r.seeders != null || r.leechers != null ? (r.seeders ?? "—") + " / " + (r.leechers ?? "—") : null,
            langs, r.quality, r.rejections.join(" · ") || (r.rejected ? "Rejected" : "No rejection reported")])
            add(row,"td",value || "—");
          if (canGrab) {
            const cell = add(row,"td");
            const button = add(cell,"button",r.grabStatus || "Download");
            button.type = "button";
            button.disabled = !r.grab_token || Boolean(r.grabStatus);
            if (!r.grab_token) button.title = "Unavailable for this title";
            if (r.grabError) add(cell,"small",r.grabError);
            button.onclick = async () => {
              if (r.grabStatus) return;
              if ((r.rejected || r.rejections.length) &&
                  !window.confirm(service + " flagged this release:\n" + r.rejections.join("\n") +
                    "\n\nDownload " + r.title + " anyway?")) return;
              r.grabStatus = "Sending…";
              update();
              try {
                await this._hass.callWS({type:"radarr_sonarr_activity/grab_release",
                  server_id:server, app, token:r.grab_token});
                r.grabStatus = "Sent to " + service;
              } catch (error) {
                r.grabStatus = "Check status";
                r.grabError = error.message || "Check the server queue and search again.";
              }
              if (dialog.isConnected) update();
            };
          }
        }
        message.textContent = matches.length + " of " + releases.length + " releases";
      };
      filter.oninput = update;
      update();
    } catch (error) {
      message.textContent = error.message || "Could not load releases.";
    }
  }

  render() {
    if (this.shadowRoot.querySelector("dialog[open]")) return;
    const expanded = new Set(Array.from(this.shadowRoot.querySelectorAll("details[open]"), box => box.dataset.key));
    const focusedKey = this.shadowRoot.activeElement?.closest("details")?.dataset.key;
    this.shadowRoot.innerHTML = `<style>
      :host{display:block;container-type:inline-size}ha-card{padding:16px}
      h2{font-size:19px;margin:0 0 12px}h3{margin:0 0 10px;font-size:16px}h4{margin:6px 0}
      .columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:16px;align-items:start}
      @container(max-width:415px){.columns{grid-template-columns:1fr}}
      section,details{min-width:0}details{margin-bottom:12px;padding:8px;background:var(--secondary-background-color);border-radius:8px}
      .heading{display:flex;align-items:center;gap:8px;padding-bottom:7px;border-bottom:4px solid var(--divider-color)}
      summary.heading{cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}
      .heading::after{content:"";width:7px;height:7px;flex:none;margin-inline-start:auto;margin-inline-end:4px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg)}
      details[open]>.heading::after{transform:rotate(225deg)}.heading:focus-visible{outline:2px solid var(--primary-color)}
      .heading img{width:48px;aspect-ratio:2/3;object-fit:cover;border-radius:4px}.heading strong,.event{overflow-wrap:anywhere}
      .queued{border-color:#834cc2}.downloaded{border-color:#008747}.unmonitored{border-color:#aaa}
      .missing,.attention{border-color:#e75050}.optional{border-color:#ffa600}.unreleased{border-color:#619be4}
      .event{padding:5px 0 2px;font-size:13px}.event+.event{border-top:1px solid var(--divider-color)}
      small,p{display:block;color:var(--secondary-text-color);line-height:1.45}p{margin:5px 0}
      .filters{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:12px}
      .filters button{font:inherit;font-size:12px;color:var(--primary-text-color);background:var(--secondary-background-color);border:1px solid var(--divider-color);padding:5px 8px;border-radius:12px;cursor:pointer}
      .filters [aria-pressed=true]{border-color:var(--primary-color);font-weight:bold}
      .library-title{padding:7px;margin-bottom:7px;background:var(--secondary-background-color);border-radius:8px}
      .library-title .heading::after{display:none}.library-title details{margin:0}.library-title summary{cursor:pointer}
      dialog{width:min(95vw,960px);box-sizing:border-box;max-height:85vh;overflow:auto;padding:16px;border:1px solid var(--divider-color);border-radius:12px;background:var(--card-background-color,#fff);color:var(--primary-text-color)}
      dialog::backdrop{background:#0009}dialog header{display:flex;justify-content:space-between;align-items:center;gap:12px}
      dialog input{padding:8px;width:100%;margin-bottom:8px}dialog table{border-collapse:collapse;font-size:13px;width:100%}
      dialog td,dialog th{text-align:left;padding:7px;border-bottom:1px solid var(--divider-color)}dialog td:first-child{min-width:170px;overflow-wrap:anywhere}
      .search-releases,dialog button{padding:6px 10px;margin-top:5px;border:1px solid var(--divider-color);border-radius:8px;background:var(--secondary-background-color);color:var(--primary-text-color);cursor:pointer}
      .warning{color:var(--warning-color)}progress{width:100%;height:6px;accent-color:var(--primary-color)}
    </style><ha-card></ha-card>`;
    const card = this.shadowRoot.querySelector("ha-card");
    add(card,"h2",this.config.title);
    const controls = add(card,"div");
    controls.className = "filters";
    controls.setAttribute("role","group");
    controls.setAttribute("aria-label","Filter by status");
    for (const [key, name] of Object.entries(filters)) {
      const button = add(controls,"button",name);
      button.type = "button";
      button.setAttribute("aria-pressed",String(key === this.filter));
      button.onclick = () => {
        if (key === this.filter) return;
        const changeSource = (key === "activity") !== (this.filter === "activity");
        this.filter = key;
        if (changeSource) {
          this.version++;
          this.data = null;
          this.error = "";
        }
        this.render();
        this.shadowRoot.querySelector('.filters [aria-pressed="true"]')?.focus({preventScroll:true});
        if (changeSource) this.refresh();
      };
    }
    if (this.error || !this.data) {
      add(card,"p",this.error || "Loading activity…");
      return;
    }
    const columns = add(card,"div");
    columns.className = "columns";
    for (const app of ["radarr","sonarr"].filter(k => this.config[k])) {
      const column = add(columns,"section");
      add(column,"h3",app === "radarr" ? "Radarr · Movies" : "Sonarr · TV shows");
      const limit = Number(app === "radarr" ? this.config.max_movies : this.config.max_shows);
      let remaining = Number.isSafeInteger(limit) && limit > 0 ? limit : Infinity;
      let totalTitles = 0;
      let shownTitles = 0;
      function visibleTitles(entries) {
        totalTitles += entries.length;
        const visible = entries.slice(0, remaining);
        remaining -= visible.length;
        shownTitles += visible.length;
        return visible;
      }
      if (this.data.missing.includes(app)) add(column,"p",`Connect ${label(app)} in Settings → Devices & services.`);
      const servers = new Map();
      for (const source of this.data.sources.filter(s => s.app === app)) {
        const key = source.server_id || source.server;
        if (!servers.has(key)) servers.set(key,[]);
        servers.get(key).push(source);
      }
      for (const [serverId, sources] of servers) {
        if (servers.size > 1) add(column,"h4",sources[0].server);
        const titles = new Map();
        for (const source of sources) {
          if (source.section === "library") {
            if (source.error) { add(column,"p",source.error); continue; }
            const matches = source.rows.filter(row => row.category === this.filter);
            if (!matches.length) add(column,"small","No matching titles.");
            for (const row of visibleTitles(matches)) {
              const box = add(column,"div");
              box.className = "library-title";
              const heading = add(box,"div");
              heading.className = "heading " + row.category;
              if (row.poster) {
                const img = add(heading,"img");
                img.alt = ""; img.loading = "lazy"; img.referrerPolicy = "no-referrer";
                img.onerror = () => img.remove(); img.src = row.poster;
              }
              add(heading,"strong",row.title);
              this.searchButton(box,serverId,row,app);
              if (row.episodes.length) {
                const episodes = add(box,"details");
                episodes.dataset.key = JSON.stringify([app,serverId,row.media_id,this.filter]);
                episodes.open = expanded.has(episodes.dataset.key);
                const summary = add(episodes,"summary",row.episodes.length + (row.episodes.length === 1 ? " episode" : " episodes"));
                if (episodes.dataset.key === focusedKey) summary.focus({preventScroll:true});
                add(episodes,"small",row.episodes.join(" · "));
              }
            }
            continue;
          }
          const section = source.section === "queue" ? "Queue" : "Recent history";
          if (source.error) { add(column,"p",section + ": " + source.error); continue; }
          if (!source.rows.length) add(column,"small",section + " is empty.");
          if (source.total > source.rows.length) add(column,"small",section + ": showing " + source.rows.length + " of " + source.total);
          for (const item of source.rows) {
            const key = item.media_id ?? item.title;
            if (!titles.has(key)) titles.set(key,[]);
            titles.get(key).push({...item, section:source.section});
          }
        }
        for (const [titleId, items] of visibleTitles([...titles])) {
          const box = drawTitle(column, items, JSON.stringify([app, serverId, titleId]), expanded, focusedKey);
          this.searchButton(box,serverId,items[0],app);
        }
      }
      if (shownTitles < totalTitles) add(column,"small",`Showing ${shownTitles} of ${totalTitles} titles`);
    }
  }
  getCardSize() { return 5; }
}
if (!customElements.get("radarr-sonarr-activity-card")) customElements.define("radarr-sonarr-activity-card", MediaActivityCard);
window.customCards = window.customCards || [];
if (!window.customCards.some(card => card.type === "radarr-sonarr-activity-card")) {
  window.customCards.push({type:"radarr-sonarr-activity-card",name:"Radarr & Sonarr Activity",description:"Movie and TV download queues, import issues and recent history."});
}

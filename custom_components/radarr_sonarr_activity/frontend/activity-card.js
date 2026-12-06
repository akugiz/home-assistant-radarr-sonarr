const fields = {radarr:"Show Radarr movies", sonarr:"Show Sonarr TV shows", queue:"Show queue", history:"Show recent history"};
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

class MediaActivityCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({mode:"open"});
  }
  static getStubConfig() { return {title:"Media activity", radarr:true, sonarr:true, queue:true, history:true}; }
  static getConfigForm() {
    return {schema:[{name:"title",selector:{text:{}}}, ...Object.keys(fields).map(name => ({
      name, default:true, selector:{boolean:{}},
    }))], computeLabel:field => fields[field.name] || "Card title"};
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
    const sections = ["queue","history"].filter(k => this.config[k]);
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
  render() {
    this.shadowRoot.innerHTML = `<style>
      ha-card{display:block;padding:16px}h2{font-size:19px;margin:0 0 12px}
      h3{margin:16px 0 5px;font-size:15px}p{margin:6px 0}article{padding:9px 0;border-top:1px solid var(--divider-color)}
      strong,small{display:block;overflow-wrap:anywhere}small,p{color:var(--secondary-text-color);line-height:1.45}
      .warning{color:var(--warning-color)}progress{width:100%;height:6px;accent-color:var(--primary-color)}
    </style><ha-card></ha-card>`;
    const card = this.shadowRoot.querySelector("ha-card");
    function add(parent, tag, text) {
      const node = document.createElement(tag);
      node.textContent = text;
      parent.append(node);
      return node;
    }
    add(card,"h2",this.config.title);
    if (this.error || !this.data) {
      add(card,"p",this.error || "Loading activity…");
      return;
    }
    for (const app of this.data.missing) add(card,"p",`Connect ${label(app)} in Home Assistant under Settings → Devices & services.`);
    for (const source of this.data.sources) {
      const queue = source.section === "queue";
      const server = source.server.toLowerCase() === source.app ? label(source.app) : label(source.app) + " · " + source.server;
      add(card,"h3",server + (queue ? " · Queue" : " · Recent history"));
      if (source.error) { add(card,"p",source.error); continue; }
      if (!source.rows.length) add(card,"p",queue ? "Queue is empty." : "No recent events.");
      for (const item of source.rows) {
        const row = add(card,"article","");
        add(row,"strong",item.title);
        const info = [label(item.state)];
        if (queue && item.percent != null) info.push(item.percent + "%");
        if (item.eta) info.push(item.eta + " left");
        if (item.date) info.push(new Date(item.date).toLocaleString());
        add(row,"small",info.join(" · "));
        if (queue && item.percent != null) {
          const bar = add(row,"progress","");
          bar.max = 100; bar.value = item.percent; bar.setAttribute("aria-label","Download progress");
        }
        if (item.messages?.length || ["warning","error"].includes(item.severity)) {
          add(row,"small",item.messages?.join(" · ") || label(item.severity)).className = "warning";
        }
      }
      if (source.total > source.rows.length) add(card,"small",`Showing ${source.rows.length} of ${source.total}`);
    }
  }
  getCardSize() { return 5; }
}
if (!customElements.get("radarr-sonarr-activity-card")) customElements.define("radarr-sonarr-activity-card", MediaActivityCard);
window.customCards = window.customCards || [];
if (!window.customCards.some(card => card.type === "radarr-sonarr-activity-card")) {
  window.customCards.push({type:"radarr-sonarr-activity-card",name:"Radarr & Sonarr Activity",description:"Movie and TV download queues, import issues and recent history."});
}

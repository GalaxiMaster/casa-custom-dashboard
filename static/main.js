let lastStats = null;
let cachedConfig = null;

const API = '/api/stats';

// Assign colors to dirs dynamically
const DIR_COLORS = ['#00e5ff','#ff3d71','#ffd600','#b04cff','#00e676'];

function setClass(el, pct) {
  el.classList.remove('warn','danger');
  if (pct > 90) el.classList.add('danger');
  else if (pct > 70) el.classList.add('warn');
}

function fmt(v) { return v !== undefined && v !== null ? v : '--'; }

function updateClock() {
  document.getElementById('clock').textContent = new Date().toLocaleTimeString('en-GB', {hour12: false});
}

document.addEventListener('DOMContentLoaded', () => {
  renderServiceCards();
  fetchStats();
  setInterval(() => {
    if (!document.hidden) fetchStats();
  }, 3000);

  updateClock();
  setInterval(updateClock, 1000);
});

async function getConfig() {
  if (!cachedConfig) {
    cachedConfig = await fetch("/api/config").then(r => r.json());
  }
  return cachedConfig;
}

async function fetchStats() {
  try {
    const res = await fetch(API);
    if (!res.ok) throw new Error('bad response');
    const d = await res.json();
    document.getElementById('status-dot').className = 'live';

    lastStats = d;
    // console.log(lastStats);
    // CPU
    const cpu = d.cpu;
    const cpuEl = document.getElementById('cpu-val');
    cpuEl.textContent = cpu + '%';
    cpuEl.classList.remove('loading');
    setClass(cpuEl, cpu);
    const cpuBar = document.getElementById('cpu-bar');
    cpuBar.style.width = cpu + '%';
    setClass(cpuBar, cpu);
    const tempEl = document.getElementById('cpu-temp');
    if (d.temp !== null) {
      tempEl.textContent = `TEMP ${d.temp}°C`;
      if (d.temp > 85) tempEl.style.color = 'var(--accent2)';
      else if (d.temp > 70) tempEl.style.color = 'var(--accent3)';
      else tempEl.style.color = '';
    } else {
      tempEl.textContent = 'TEMP N/A';
    }

    // RAM
    const ram = d.ram;
    const ramEl = document.getElementById('ram-val');
    ramEl.textContent = ram.percent + '%';
    ramEl.classList.remove('loading');
    setClass(ramEl, ram.percent);
    document.getElementById('ram-sub').textContent = `${ram.used_gb} / ${ram.total_gb} GB`;
    const ramBar = document.getElementById('ram-bar');
    ramBar.style.width = ram.percent + '%';
    setClass(ramBar, ram.percent);

    // Network
    const net = d.network;
    const rxEl = document.getElementById('net-rx');
    rxEl.textContent = net.rx_mbps + ' MB/s';
    rxEl.classList.remove('loading');
    const txEl = document.getElementById('net-tx');
    txEl.textContent = net.tx_mbps + ' MB/s';
    txEl.classList.remove('loading');
    document.getElementById('net-iface').textContent = 'iface: ' + net.type;

    // Disk I/O
    const dio = d.disk_io;
    const drEl = document.getElementById('disk-read');
    drEl.textContent = dio.read_mbps + ' MB/s';
    drEl.classList.remove('loading');
    const dwEl = document.getElementById('disk-write');
    dwEl.textContent = dio.write_mbps + ' MB/s';
    dwEl.classList.remove('loading');
    updateDriveIO(dio.drives);

    // Storage
    const st = d.storage;
    const totalUsedGb = st.used_gb;
    const totalGb = st.total_tb * 1024;
    document.getElementById('storage-totals').innerHTML =
      `<span>${st.used_gb} GB</span> used of <span>${st.total_tb} TB</span> &nbsp;·&nbsp; <span>${st.free_gb} GB</span> free`;

    const barWrap = document.getElementById('storage-bar');
    const legend = document.getElementById('storage-legend');
    barWrap.innerHTML = '';
    legend.innerHTML = '';

    let accountedGb = 0;
    st.dirs.forEach((dir, i) => {
      const color = DIR_COLORS[i % DIR_COLORS.length];
      const pct = Math.max(0, (dir.size_gb / totalGb) * 100);
      accountedGb += dir.size_gb;

      const seg = document.createElement('div');
      seg.className = 'storage-seg';
      seg.style.width = pct + '%';
      seg.style.background = color;
      seg.title = `${dir.name}: ${dir.size_gb} GB`;
      barWrap.appendChild(seg);

      const li = document.createElement('div');
      li.className = 'legend-item';
      li.innerHTML = `<div class="legend-dot" style="background:${color}"></div>${dir.name} <span class="legend-val">${dir.size_gb} GB</span>`;
      legend.appendChild(li);
    });

    // Free space segment
    const freePct = Math.max(0, (st.free_gb / totalGb) * 100);
    const freeSeg = document.createElement('div');
    freeSeg.className = 'storage-seg';
    freeSeg.style.width = freePct + '%';
    freeSeg.style.background = 'var(--border)';
    freeSeg.style.flexGrow = '1';
    freeSeg.title = `Free: ${st.free_gb} GB`;
    barWrap.appendChild(freeSeg);

    const freeLi = document.createElement('div');
    freeLi.className = 'legend-item';
    freeLi.innerHTML = `<div class="legend-dot" style="background:var(--muted)"></div>Free <span class="legend-val">${st.free_gb} GB</span>`;
    legend.appendChild(freeLi);

    // qbittorrent
    const qbittorrent = d.qbittorrent;
    const qbittorrentCard = document.getElementById('qbittorrent-card');
    if (!qbittorrent.connected) {
      qbittorrentCard.classList.add('offline');
      document.getElementById('torrent-list').innerHTML = '<div class="no-torrents">Cannot connect to qbittorrent</div>';
      return;
    }
    qbittorrentCard.classList.remove('offline');
    document.getElementById('qbittorrent-dl').textContent = qbittorrent.dl_mbps + ' MB/s';
    document.getElementById('qbittorrent-up').textContent = qbittorrent.up_mbps + ' MB/s';

    const list = document.getElementById('torrent-list');
    if (qbittorrent.torrents.length === 0) {
      list.innerHTML = '<div class="no-torrents">No active torrents</div>';
    } else {
      list.innerHTML = qbittorrent.torrents.map(t => {
        const stateClass = t.state.includes('download') ? 'downloading' : t.state.includes('seed') ? 'seeding' : 'other';
        const stateLabel = t.state.includes('download') ? 'DL' : t.state.includes('seed') ? 'SEED' : t.state.toUpperCase().slice(0,6);
        return `
          <div class="torrent-item">
            <div class="torrent-name">${t.name}</div>
            <div style="display:flex;gap:8px;align-items:center">
              <span class="torrent-state ${stateClass}">${stateLabel}</span>
              <span class="torrent-speeds">↓${t.dlspeed} ↑${t.upspeed} MB/s</span>
            </div>
            <div class="torrent-progress-wrap">
              <div class="torrent-progress-fill" style="width:${t.progress}%"></div>
            </div>
          </div>`;
      }).join('');
    }
    for (const service of ((await getConfig()).services)) {
      if (!service.enabled) continue;
      const dot = document.getElementById(`dot-${service.id}`);
      if (!dot) continue;
      const status = d.dockerImages.containers.find(c => c.name === service.id).status;
      console.log(status);
      const statusMap = {
        'running': 'live',
        'restarting': 'stopped', // warning
        'paused': 'stopped', // warning
        'exited': 'stopped',
        'dead': 'errored',
        'created': 'stopped'
      };

      const allStatusClasses = Object.values(statusMap);
      dot.classList.remove(...allStatusClasses);

      if (statusMap[status]) {
        dot.classList.add(statusMap[status]);
      }
    }

  } catch(e) {
    document.getElementById('status-dot').className = '';
    console.error('Failed to fetch stats:', e);
  }
}

function toggleDio() {
  const list = document.getElementById('dio-list');
  const btn = document.getElementById('dio-toggle');
  list.classList.toggle('open');
  btn.textContent = list.classList.contains('open') ? '▼ PER DRIVE' : '▶ PER DRIVE';
}

function updateDriveIO(drives) {
  const list = document.getElementById('dio-list');
  if (!drives || drives.length === 0) return;
  list.innerHTML = drives.map(d => `
    <div class="drive-row">
      <div class="drive-header">
        <span class="drive-name">${d.dev}</span>
        <span class="drive-stats">↓ ${d.read_mbps} &nbsp; ↑ <span style="color:var(--accent3)">${d.write_mbps}</span> MB/s</span>
      </div>
    </div>`).join('');
}

fetchStats();
setInterval(() => {
  if (!document.hidden) fetchStats();
}, 3000);
async function renderServiceCards() {
  const grid = document.getElementById('services-grid');
  const config = await getConfig();

  // Group services
  const parented = {};
  config.services.forEach(c => {
    const g = c.group || 'Services';
    if (!parented[g]) parented[g] = [];
    parented[g].push(c);
  });

  grid.innerHTML = config.services.map(c => {
    if (c.group) return '';
    return renderCard(c, parented[c.name]);
  }).join('')
}

function renderCard(c, children) {
  const span = c.span ?? 1;

  let body;
  switch (c.id) {
    case 'qbittorrent':
      body = `
        <div class="speed-row">
          <div class="speed-item">
            <div class="speed-label">↓ DOWNLOAD</div>
            <div class="speed-val" id="qbittorrent-dl">-- MB/s</div>
          </div>
          <div class="speed-item">
            <div class="speed-label">↑ UPLOAD</div>
            <div class="speed-val up" id="qbittorrent-up">-- MB/s</div>
          </div>
        </div>
        <div class="torrent-list" id="torrent-list">
          <div class="no-torrents loading">Connecting...</div>
        </div>
      `;
      break;
    case 'jellyfin':
      body = ``;
      break;
    default:
      body = `<div class="no-torrents">Unknown service: ${c.id}</div>`;
  }
  return `
    <div class="card" id="${c.id}-card" style="grid-column: span ${span}">
      <div class="card-header">
        <div style="display:flex;gap:10px;align-items:center">
            <div class="card-status-dot" id="dot-${c.id}"></div>
            <div class="card-title">${c.name ?? c.id}</div>
        </div>
        <button class="edit-btn" onclick="openEditModal('${c.id}')" title="Edit">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </button>
      </div>
      ${body}
      <div>
        ${children ? children.map(s => 
          `<div style="display:flex;gap:10px;align-items:center">
              <div class="card-status-dot" id="dot-${s.id}"></div>
              <div class="card-title">${s.name ?? s.id}</div>
          </div>`
        ).join('') : ''}
      </div>
    </div>
  `;
}
const addBtn = document.getElementById("addServiceBtn");
const overlay = document.getElementById("modalOverlay");
const closeBtn = document.getElementById("closeModalBtn");

addBtn.addEventListener("click", async () => {
  overlay.classList.add("open");

  const box = document.getElementById("modalContent");

  const config = await getConfig();

  const enabledIds = new Set(
      config.services.filter(s => s.enabled).map(s => s.id)
  );
  
  if (!lastStats) {
    box.textContent = "No data yet...";
    return;
  }
  if (lastStats.dockerImages && lastStats.dockerImages.containers) {
    box.innerHTML = lastStats.dockerImages.containers.map(c =>
      `<label style="display:flex; gap:10px; align-items:center; margin-bottom:10px; cursor:pointer;">
          <input type="checkbox" data-id="${c.name}" data-name="${c.name}"
                  ${enabledIds.has(c.name) ? "checked" : ""}>
          <span style="font-family:var(--mono); font-size:16px;">${c.name}</span>
      </label>`
    ).join("");
  } else {
    box.textContent = "Docker info not available.";
  }
});

document.getElementById("saveConfigBtn").addEventListener("click", async () => {
    const config = await getConfig();

    const checked = [...document.querySelectorAll("#modalContent input:checked")]
        .map(el => ({ ...config.services.find(s => s.id === el.dataset.id), 'id': el.dataset.id, 'name': el.dataset.name, 'enabled': true }))
    
    await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ services: checked })
    });
    cachedConfig.services = checked;
    console.log("Saved config:", checked);
    overlay.classList.remove("open");
    renderServiceCards();
});

closeBtn.addEventListener("click", () => {
  overlay.classList.remove("open");
});

overlay.addEventListener("click", (e) => {
  if (e.target === overlay) overlay.classList.remove("open");
});


let editingId = null;

async function openEditModal(id) {
  editingId = id;
  const config = await getConfig();
  const service = config.services.find(s => s.id === id);
  if (!service) return;

  document.getElementById('edit-name').value = service.name ?? '';
  document.getElementById('edit-group').value = service.group ?? '';
  document.getElementById('edit-span').value = service.span ?? 2;

  document.getElementById('editModal').classList.add('open');
}

document.getElementById('editCancelBtn').addEventListener('click', () => {
  document.getElementById('editModal').classList.remove('open');
});

document.getElementById('editModal').addEventListener('click', (e) => {
  if (e.target === document.getElementById('editModal'))
    document.getElementById('editModal').classList.remove('open');
});

document.getElementById('editSaveBtn').addEventListener('click', async () => {
  const config = await getConfig();
  const service = config.services.find(s => s.id === editingId);
  if (!service) return;

  service.name  = document.getElementById('edit-name').value.trim() || service.name;
  service.group = document.getElementById('edit-group').value.trim() || undefined;
  service.span  = parseInt(document.getElementById('edit-span').value);

  await fetch("/api/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config)
  });

  cachedConfig = null;
  document.getElementById('editModal').classList.remove('open');
  renderServiceCards();
});
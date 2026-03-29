import json

from flask import Flask, jsonify, send_file, request
from flask_cors import CORS
import os, time, subprocess, requests

import docker

app = Flask(__name__)
CORS(app)

QB_HOST = os.environ.get("QB_HOST", "http://192.168.0.71:8080")
QB_USER = os.environ.get("QB_USER", "admin")
QB_PASS = os.environ.get("QB_PASS", "adminadmin")
STORAGE_PATH = os.environ.get("STORAGE_PATH", "/mnt/storage")
STORAGE_DIRS = os.environ.get("STORAGE_DIRS", "Movies,TV Shows").split(",")

qb_session = requests.Session()
qb_logged_in = False

def get_docker_containers():
    try:
        client = docker.DockerClient(base_url="unix://var/run/docker.sock")
        containers = []
        for c in client.containers.list(all=True):
            containers.append({
                "name": c.name,
                "status": c.status,
                "image": c.image.tags[0] if c.image.tags else c.image.short_id

            })
        return {"available": True, "containers": containers}
    except Exception as e:
        return {"available": False, "error": str(e), "containers": []}
    
def qb_login():
    global qb_logged_in
    try:
        r = qb_session.post(f"{QB_HOST}/api/v2/auth/login",
                            data={"username": QB_USER, "password": QB_PASS}, timeout=3)
        qb_logged_in = r.text == "Ok."
    except:
        qb_logged_in = False

def read_proc(path):
    with open(path) as f:
        return f.read()

def get_cpu_usage():
    s1 = read_proc("/proc/stat").splitlines()[0].split()
    time.sleep(0.2)
    s2 = read_proc("/proc/stat").splitlines()[0].split()
    idle1, total1 = int(s1[4]), sum(int(x) for x in s1[1:])
    idle2, total2 = int(s2[4]), sum(int(x) for x in s2[1:])
    return round(100 * (1 - (idle2 - idle1) / (total2 - total1)), 1)

def get_ram():
    lines = {l.split(":")[0]: int(l.split()[1]) for l in read_proc("/proc/meminfo").splitlines() if ":" in l}
    total = lines["MemTotal"]
    avail = lines.get("MemAvailable", lines.get("MemFree", 0))
    used = total - avail
    return {"used_gb": round(used/1024/1024, 2), "total_gb": round(total/1024/1024, 2), "percent": round(100*used/total, 1)}

def get_cpu_temp():
    paths = ["/sys/class/thermal/thermal_zone0/temp", "/sys/class/hwmon/hwmon0/temp1_input"]
    for p in paths:
        try:
            return round(int(open(p).read().strip()) / 1000, 1)
        except:
            pass
    try:
        out = subprocess.check_output(["sensors", "-u"], timeout=2, text=True)
        for line in out.splitlines():
            if "temp1_input" in line:
                val = float(line.split(":")[1].strip())
                if val > 0:
                    return round(val, 1)
    except:
        pass
    return None

_net_prev = None
_net_time = None

def get_network():
    def get_iface_type(iface):
        if os.path.exists(f"/sys/class/net/{iface}/wireless"):
            return "wifi"
        else:
            return "ethernet"
        
    global _net_prev, _net_time
    iface = None
    try:
        lines = read_proc("/proc/net/dev").splitlines()[2:]
        for line in lines:
            name = line.split(":")[0].strip()
            if name != "lo":
                iface = name
                parts = line.split(":")[1].split()
                rx, tx = int(parts[0]), int(parts[8])
                break
    except:
        return {"rx_mbps": 0, "tx_mbps": 0, "iface": "unknown"}
    now = time.time()
    if _net_prev and _net_time:
        dt = now - _net_time
        rx_mbps = round((rx - _net_prev[0]) / dt / 1024 / 1024, 2)
        tx_mbps = round((tx - _net_prev[1]) / dt / 1024 / 1024, 2)
    else:
        rx_mbps = tx_mbps = 0
    _net_prev = (rx, tx)
    _net_time = now
    iface_type = get_iface_type(iface)
    return {"rx_mbps": rx_mbps, "tx_mbps": tx_mbps, "iface": iface, "type": iface_type}

_disk_prev = None
_disk_time = None

def get_disk_io():
    global _disk_prev, _disk_time
    SECTOR = 512
    per_drive = {}
    total_r = total_w = 0
    try:
        lines = read_proc("/proc/diskstats").splitlines()
        for line in lines:
            parts = line.split()
            if len(parts) < 14:
                continue
            name = parts[2]
            if any(name.startswith(x) for x in ["sd", "nvme", "hd"]) and not name[-1].isdigit():
                r, w = int(parts[5]), int(parts[9])
                per_drive[name] = (r, w)
                total_r += r
                total_w += w
    except:
        return {"read_mbps": 0, "write_mbps": 0, "drives": []}

    now = time.time()
    result_drives = []
    if _disk_prev and _disk_time:
        dt = now - _disk_time
        total_r_mbps = max(0, round((total_r - _disk_prev["total"][0]) * SECTOR / dt / 1024 / 1024, 2))
        total_w_mbps = max(0, round((total_w - _disk_prev["total"][1]) * SECTOR / dt / 1024 / 1024, 2))
        for name, (r, w) in per_drive.items():
            prev = _disk_prev.get(name, (r, w))
            dr = max(0, round((r - prev[0]) * SECTOR / dt / 1024 / 1024, 2))
            dw = max(0, round((w - prev[1]) * SECTOR / dt / 1024 / 1024, 2))
            result_drives.append({"dev": name, "read_mbps": dr, "write_mbps": dw})
    else:
        total_r_mbps = total_w_mbps = 0

    _disk_prev = {name: vals for name, vals in per_drive.items()}
    _disk_prev["total"] = (total_r, total_w)
    _disk_time = now
    return {
        "read_mbps": total_r_mbps,
        "write_mbps": total_w_mbps,
        "drives": sorted(result_drives, key=lambda x: x["dev"])
    }

def get_storage():
    result = {"total_tb": 0, "used_gb": 0, "free_gb": 0, "dirs": [], "drives": []}

    # Pool totals
    try:
        st = os.statvfs(STORAGE_PATH)
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
        used = total - free
        result["total_tb"] = round(total / 1024**4, 2)
        result["used_gb"] = round(used / 1024**3, 1)
        result["free_gb"] = round(free / 1024**3, 1)
    except:
        pass

    # Folder breakdown
    dirs = []
    for d in STORAGE_DIRS:
        path = os.path.join(STORAGE_PATH, d.strip())
        try:
            out = subprocess.check_output(["du", "-sb", path], timeout=10, text=True)
            size_bytes = int(out.split()[0])
            dirs.append({"name": d.strip(), "size_gb": round(size_bytes / 1024**3, 1)})
        except:
            dirs.append({"name": d.strip(), "size_gb": 0})
    result["dirs"] = dirs

    # Individual physical drives via /proc/mounts
    drives = []
    seen_mounts = set()
    try:
        with open("/proc/mounts") as f:
            mounts = f.readlines()
        for line in mounts:
            parts = line.split()
            if len(parts) < 3:
                continue
            dev, mountpoint = parts[0], parts[1]
            devname = os.path.basename(dev)
            if not any(devname.startswith(x) for x in ["sd", "nvme", "hd", "vd"]):
                continue
            if mountpoint in seen_mounts:
                continue
            seen_mounts.add(mountpoint)
            try:
                st = os.statvfs(mountpoint)
                total = st.f_blocks * st.f_frsize
                if total == 0:
                    continue
                free = st.f_bavail * st.f_frsize
                used = total - free
                drives.append({
                    "dev": devname,
                    "mount": mountpoint,
                    "total_gb": round(total / 1024**3, 1),
                    "used_gb": round(used / 1024**3, 1),
                    "free_gb": round(free / 1024**3, 1),
                    "percent": round(100 * used / total, 1),
                })
            except:
                pass
    except:
        pass

    result["drives"] = sorted(drives, key=lambda x: x["dev"])
    return result

def get_qbittorrent():
    global qb_logged_in
    if not qb_logged_in:
        qb_login()
    try:
        torrents = qb_session.get(f"{QB_HOST}/api/v2/torrents/info?filter=active", timeout=3).json()
        transfer = qb_session.get(f"{QB_HOST}/api/v2/transfer/info", timeout=3).json()
        active = []
        for t in torrents[:10]:
            active.append({
                "name": t["name"],
                "progress": round(t["progress"] * 100, 1),
                "dlspeed": round(t["dlspeed"] / 1024 / 1024, 2),
                "upspeed": round(t["upspeed"] / 1024 / 1024, 2),
                "state": t["state"],
            })
        return {
            "dl_mbps": round(transfer.get("dl_info_speed", 0) / 1024 / 1024, 2),
            "up_mbps": round(transfer.get("up_info_speed", 0) / 1024 / 1024, 2),
            "torrents": active,
            "connected": True,
        }
    except:
        qb_logged_in = False
        return {"connected": False, "torrents": [], "dl_mbps": 0, "up_mbps": 0}

@app.route("/api/stats")
def stats():
    return jsonify({
        "cpu": get_cpu_usage(),
        "ram": get_ram(),
        "temp": get_cpu_temp(),
        "network": get_network(),
        "disk_io": get_disk_io(),
        "storage": get_storage(),
        "qbittorrent": get_qbittorrent(),
        "timestamp": time.time(),
        "dockerImages": get_docker_containers(),
    })

@app.route("/")
def index():
    return send_file("/app/index.html")


CONFIG_PATH = "app/config.json"

DEFAULT_CONFIG = {
    "services": [
        {"id": "qbittorrent", "label": "qBittorrent", "enabled": True},
        {"id": "jellyfin", "label": "Jellyfin", "enabled": True},
    ]
}

def load_config():
    if os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH) as f:
            return json.load(f)
    return DEFAULT_CONFIG

@app.route("/api/config", methods=["GET"])
def get_config():
    return jsonify(load_config())

@app.route("/api/config", methods=["POST"])
def save_config():
    data = request.get_json(force=True, silent=True)
    if not data:
        return jsonify({"error": "No JSON received"}), 400
    with open(CONFIG_PATH, "w") as f:
        json.dump(data, f, indent=2)
    return jsonify({"ok": True})

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=8888, debug=False)
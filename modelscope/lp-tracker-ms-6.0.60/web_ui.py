"""零外链自包含 Web 智能座舱行程轨迹与充电可视化工作台（FastAPI 直出单页应用）。

安全与隐私契约：
1. 本 HTML 静态壳绝不内嵌任何车辆 VIN、账号、经纬度或地名数据；
2. 默认展示微晶密码锁，所有数据均由前端携带 `X-Tracker-Secret` 请求受防爆破保护的 `/api/*` 接口加载；
3. 使用浏览器本地 `localStorage`（带内存回退）保存可选记住状态，完美兼容魔搭创空间与 HF Spaces 的跨域 iframe（不依赖 Cookie）；
4. 零国外 CDN 依赖：内置 HTML5 Canvas + 高德矢量瓦片无级缩放/拖拽与 60FPS 轨迹回放引擎，国内毫秒级秒开。
"""

from __future__ import annotations

import html
from pathlib import Path


def render_dashboard_html(platform_badge: str = "Private Cloud", pre_authenticated: bool = False) -> str:
    safe_badge = html.escape((platform_badge or "Private Cloud").strip()[:32])
    lock_attrs = ' style="display:none;"' if pre_authenticated else ""
    shell_attrs = ' class="unlocked" data-preauthed="1"' if pre_authenticated else ""
    return (
        _DASHBOARD_HTML_TEMPLATE.replace("__PLATFORM_BADGE__", safe_badge)
        .replace("__LOCK_OVERLAY_ATTRS__", lock_attrs)
        .replace("__APP_SHELL_ATTRS__", shell_attrs)
    )


def render_deploy_guide_html() -> str:
    """读取与本模块同目录保存的独立部署教程 HTML 源文件（支持各服务器独立托管与免发版热更新）。"""
    guide_file = Path(__file__).resolve().with_name("guide.html")
    if guide_file.is_file():
        return guide_file.read_text(encoding="utf-8")
    return "<!DOCTYPE html><html><head><meta charset='utf-8'/></head><body>Guide not found</body></html>"


_DASHBOARD_HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0,maximum-scale=1.0,user-scalable=no"/>
<title>行程轨迹工作台</title>
<style>
  :root {
    --bg-root: #0f1318;
    --bg-header: #141920;
    --bg-sidebar: #141920;
    --bg-card: rgba(24, 30, 38, 0.94);
    --bg-inset: rgba(255, 255, 255, 0.055);
    --bg-hover: rgba(255, 255, 255, 0.075);
    --bg-selected: rgba(0, 200, 83, 0.13);
    --border-soft: rgba(255, 255, 255, 0.09);
    --border-strong: rgba(255, 255, 255, 0.16);
    --text-main: #f0f3f6;
    --text-sub: #8b95a5;
    --text-muted: #5e6775;
    --accent-green: #00c853;
    --accent-warn: #f59e0b;
    --accent-red: #ef4444;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: var(--bg-root); color: var(--text-main);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  button, input, textarea { font-family: inherit; color: inherit; }

  /* 密码门禁遮罩 */
  #lockOverlay {
    position: fixed; inset: 0; z-index: 200;
    background: radial-gradient(circle at 50% 25%, #1c2430 0%, #0d1117 75%);
    display: flex; align-items: center; justify-content: center; padding: 20px;
  }
  .lock-card {
    width: 100%; max-width: 400px;
    background: #181e27; border: 1px solid var(--border-strong);
    border-radius: 20px; padding: 28px 26px;
    box-shadow: 0 24px 60px rgba(0,0,0,0.55);
  }
  .lock-title { display: flex; align-items: center; gap: 10px; font-size: 19px; font-weight: 700; margin-bottom: 6px; }
  .lock-dot { width: 10px; height: 10px; border-radius: 50%; background: var(--accent-green); box-shadow: 0 0 10px var(--accent-green); }
  .lock-desc { font-size: 12.5px; color: var(--text-sub); line-height: 1.55; margin-bottom: 20px; }
  .lock-input {
    width: 100%; height: 44px; padding: 0 14px;
    background: rgba(0,0,0,0.28); border: 1px solid var(--border-strong);
    border-radius: 12px; font-size: 14px; outline: none; transition: border-color 0.18s;
  }
  .lock-input:focus { border-color: var(--accent-green); }
  .lock-row { display: flex; align-items: center; justify-content: space-between; margin: 12px 0 18px; font-size: 12.5px; color: var(--text-sub); }
  .lock-row label { display: flex; align-items: center; gap: 7px; cursor: pointer; user-select: none; }
  .lock-btn {
    width: 100%; height: 44px; border: none; border-radius: 12px;
    background: #e6edf3; color: #11161d; font-size: 14px; font-weight: 700;
    cursor: pointer; transition: opacity 0.15s;
  }
  .lock-btn:hover { opacity: 0.92; }
  .lock-btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .lock-err { margin-top: 12px; font-size: 12.5px; color: var(--accent-red); min-height: 18px; line-height: 1.45; }

  /* 主工作台骨架 */
  #appShell { display: none; flex-direction: column; width: 100%; height: 100%; }
  #appShell.unlocked { display: flex; }

  /* 顶部总览栏 */
  .topbar {
    min-height: 50px; flex-shrink: 0;
    background: var(--bg-header); border-bottom: 1px solid var(--border-soft);
    display: flex; align-items: center; justify-content: space-between;
    padding: 6px 16px; gap: 12px; z-index: 30;
  }
  .brand-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex-shrink: 0; }
  .menu-toggle {
    display: none; background: var(--bg-inset); border: 1px solid var(--border-soft);
    border-radius: 8px; width: 32px; height: 32px; cursor: pointer; align-items: center; justify-content: center; font-size: 15px;
  }
  .status-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--accent-green); box-shadow: 0 0 8px rgba(0,200,83,0.75); flex-shrink: 0; }
  .status-dot.paused { background: var(--accent-warn); box-shadow: 0 0 8px rgba(245,158,11,0.65); }
  .brand-name { font-size: 15px; font-weight: 700; white-space: nowrap; letter-spacing: 0.2px; }
  .role-badge {
    font-size: 11px; padding: 2px 8px; border-radius: 999px;
    background: var(--bg-inset); border: 1px solid var(--border-soft); color: var(--text-sub); white-space: nowrap;
  }

  .top-right { display: flex; align-items: center; gap: 14px; overflow-x: auto; scrollbar-width: none; }
  .top-right::-webkit-scrollbar { display: none; }
  .top-stats { display: flex; align-items: center; gap: 12px; font-size: 12.5px; color: var(--text-sub); white-space: nowrap; }
  .top-stats b { color: var(--text-main); font-weight: 700; margin-left: 3px; font-variant-numeric: tabular-nums; }
  .top-live-group, .top-cum-group { display: inline-flex; align-items: center; gap: 12px; }
  .top-stats-divider {
    display: inline-block; width: 1px; height: 14px;
    background: rgba(255, 255, 255, 0.14); flex-shrink: 0;
  }
  .stat-live-loc {
    display: inline-flex; align-items: center; gap: 2px;
    padding: 3px 8px; border-radius: 7px;
    background: rgba(255, 255, 255, 0.05); border: 1px solid var(--border-soft);
    transition: background 0.15s, border-color 0.15s;
  }
  .stat-live-loc.clickable { cursor: pointer; }
  .stat-live-loc.clickable:hover { background: rgba(255, 255, 255, 0.10); border-color: var(--border-strong); }
  .stat-live-loc b {
    max-width: 175px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; vertical-align: bottom;
  }
  .stat-tone-charging b { color: #4ade80; }
  .stat-tone-warn b { color: #fbbf24; }
  .stat-tone-alert b { color: #f87171; }
  .stat-tone-active b { color: #e2e8f0; }
  .stat-guard-chip {
    display: inline-flex; align-items: center;
    padding: 2px 8px; border-radius: 6px;
    background: rgba(255, 255, 255, 0.045); border: 1px solid var(--border-soft);
  }
  .stat-guard-chip b { margin-left: 0; font-weight: 600; font-size: 12px; }
  .stat-guard-chip.good { background: rgba(0, 200, 83, 0.09); border-color: rgba(0, 200, 83, 0.28); }
  .stat-guard-chip.good b { color: #4ade80; }
  .stat-guard-chip.warn { background: rgba(245, 158, 11, 0.15); border-color: rgba(245, 158, 11, 0.48); }
  .stat-guard-chip.warn b { color: #fbbf24; }
  .stat-storage-chip {
    padding: 3px 9px; border-radius: 7px;
    background: rgba(0, 200, 83, 0.10); border: 1px solid rgba(0, 200, 83, 0.34);
    cursor: pointer; transition: background 0.15s, border-color 0.15s;
  }
  .stat-storage-chip:hover { background: rgba(0, 200, 83, 0.18); border-color: rgba(0, 200, 83, 0.55); }
  .stat-storage-chip.warn { background: rgba(245, 158, 11, 0.14); border-color: rgba(245, 158, 11, 0.48); }
  .stat-storage-chip.warn b { color: #fbbf24; }
  .top-actions { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
  .pill-btn {
    height: 30px; padding: 0 11px; border-radius: 8px;
    background: var(--bg-inset); border: 1px solid var(--border-soft);
    font-size: 12px; font-weight: 500; color: var(--text-main);
    cursor: pointer; white-space: nowrap; transition: background 0.15s, border-color 0.15s;
  }
  .pill-btn:hover { background: var(--bg-hover); border-color: var(--border-strong); }
  #btnOverlay.active { background: rgba(56,189,248,0.16); border-color: rgba(56,189,248,0.5); color: #7dd3fc; font-weight: 600; }

  /* 下方主分栏 */
  .workspace { flex: 1; display: flex; min-height: 0; position: relative; }

  /* 左侧边栏 */
  .sidebar {
    width: 315px; flex-shrink: 0;
    background: var(--bg-sidebar); border-right: 1px solid var(--border-soft);
    display: flex; flex-direction: column; min-height: 0; z-index: 25;
  }
  .side-controls {
    padding: 12px 12px 10px; border-bottom: 1px solid var(--border-soft);
    display: flex; flex-direction: column; gap: 9px; position: relative; z-index: 20;
  }
  .search-box {
    width: 100%; height: 35px; padding: 0 11px;
    background: rgba(255,255,255,0.045); border: 1px solid var(--border-soft);
    border-radius: 9px; font-size: 12.5px; outline: none;
  }
  .search-box:focus { border-color: rgba(255,255,255,0.28); }
  .filter-tabs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
  .filter-tabs.has-years { grid-template-columns: 1.24fr 0.92fr 0.92fr 0.92fr; gap: 5px; }
  .filter-tab {
    height: 28px; border-radius: 7px; border: 1px solid transparent;
    background: transparent; color: var(--text-sub); font-size: 12px; cursor: pointer;
    display: flex; align-items: center; justify-content: center; gap: 4px; white-space: nowrap;
  }
  .filter-tab:hover { background: var(--bg-inset); color: var(--text-main); }
  .filter-tab.active {
    background: rgba(0, 200, 83, 0.16); border-color: rgba(0, 200, 83, 0.48);
    color: #4ade80; font-weight: 600;
  }
  .mini-arrow { font-size: 9.5px; opacity: 0.85; line-height: 1; }

  /* 高对比度纯实色跨年下拉账单浮层（不透明防背景杂光干扰，支持 10~20+ 年鼠标滚轮纵向滚动） */
  .year-dropdown {
    position: absolute; left: 12px; right: 12px; top: calc(100% - 2px);
    background: #181f29; border: 1px solid rgba(255, 255, 255, 0.20);
    border-radius: 11px; padding: 5px 5px 6px;
    box-shadow: 0 18px 42px rgba(0, 0, 0, 0.75);
    z-index: 30; display: none;
  }
  .year-dropdown.open { display: block; }
  .yd-title {
    padding: 5px 9px 6px; font-size: 10.5px; color: var(--text-muted);
    border-bottom: 1px solid var(--border-soft); margin-bottom: 3px;
    display: flex; justify-content: space-between; align-items: center;
  }
  .yd-scroll { max-height: 228px; overflow-y: auto; padding-right: 2px; }
  .yd-scroll::-webkit-scrollbar { width: 5px; }
  .yd-scroll::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.22); border-radius: 3px; }
  .yd-item {
    padding: 7px 9px; border-radius: 7px;
    display: flex; align-items: center; justify-content: space-between;
    font-size: 12px; cursor: pointer; font-variant-numeric: tabular-nums;
  }
  .yd-item:hover { background: var(--bg-hover); }
  .yd-item.selected { background: rgba(0, 200, 83, 0.15); color: #4ade80; font-weight: 600; }
  .yd-left { display: flex; align-items: center; gap: 6px; }
  .yd-dot { width: 6px; height: 6px; border-radius: 50%; background: transparent; flex-shrink: 0; }
  .yd-item.selected .yd-dot { background: var(--accent-green); }
  .yd-right { font-size: 11.5px; color: var(--text-sub); }
  .yd-item.selected .yd-right { color: #4ade80; }

  .trip-list { flex: 1; overflow-y: auto; padding-bottom: 16px; }
  .trip-list::-webkit-scrollbar { width: 5px; }
  .trip-list::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.14); border-radius: 3px; }
  .month-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 8px 14px; background: #171d26;
    border-top: 1px solid rgba(255, 255, 255, 0.05);
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    cursor: pointer; user-select: none;
    position: sticky; top: 0; z-index: 3; transition: background 0.14s;
  }
  .month-header:hover { background: #1d2530; }
  .mh-left { display: flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 700; color: var(--text-main); }
  .mh-caret { display: inline-block; width: 11px; font-size: 10px; color: var(--text-sub); transition: transform 0.16s ease; }
  .mh-caret.open { transform: rotate(90deg); color: #4ade80; }
  .mh-badge {
    font-size: 10.5px; font-weight: 500; padding: 1px 6px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.06); color: var(--text-sub); font-variant-numeric: tabular-nums;
  }
  .mh-right { font-size: 11.5px; font-weight: 600; color: #4ade80; font-variant-numeric: tabular-nums; }
  .day-header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 10px 14px 5px; font-size: 11.5px; color: var(--text-muted);
    background: var(--bg-sidebar); font-variant-numeric: tabular-nums;
  }
  .day-header .today-dot { color: var(--text-main); font-weight: 600; }
  .trip-item {
    padding: 11px 14px; border-bottom: 1px solid rgba(255,255,255,0.045);
    cursor: pointer; transition: background 0.14s; position: relative;
  }
  .trip-item:hover { background: var(--bg-hover); }
  .trip-item.selected { background: rgba(0, 200, 83, 0.12); }
  .trip-item.selected::before {
    content: ""; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--accent-green);
  }
  .trip-route {
    font-size: 13.5px; font-weight: 600; color: var(--text-main);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-bottom: 5px;
    display: flex; align-items: center; gap: 6px;
  }
  .trip-route .arrow { color: var(--text-muted); font-weight: 400; }
  .live-tag {
    font-size: 10.5px; padding: 1px 6px; border-radius: 999px;
    background: rgba(0,200,83,0.18); color: var(--accent-green); border: 1px solid rgba(0,200,83,0.45); flex-shrink: 0;
  }
  .trip-meta {
    display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--text-sub);
    font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden;
  }
  .trip-dist { color: #4ade80; font-weight: 600; }
  .empty-hint { padding: 36px 18px; text-align: center; font-size: 12.5px; color: var(--text-muted); line-height: 1.6; }

  /* 右侧地图主舞台 */
  .map-stage { flex: 1; position: relative; min-width: 0; background: #e9eef2; overflow: hidden; }
  #mapCanvas { width: 100%; height: 100%; display: block; cursor: grab; touch-action: none; }
  #mapCanvas:active { cursor: grabbing; }

  /* 左上角地图缩放与图层工具组 */
  .map-tools {
    position: absolute; top: 14px; left: 14px; z-index: 12;
    display: flex; flex-direction: column; border-radius: 10px; overflow: hidden;
    background: var(--bg-card); border: 1px solid var(--border-strong);
    box-shadow: 0 8px 24px rgba(0,0,0,0.25);
  }
  .map-tool-btn {
    width: 34px; height: 34px; border: none; background: transparent;
    color: var(--text-main); font-size: 17px; font-weight: 600; cursor: pointer;
    border-bottom: 1px solid var(--border-soft); display: flex; align-items: center; justify-content: center;
  }
  .map-tool-btn:last-child { border-bottom: none; }
  .map-tool-btn:hover { background: var(--bg-hover); }
  .map-tool-btn.active { background: rgba(0, 200, 83, 0.18); color: #4ade80; }

  /* 地图左下角紧凑车速图例（与 speedColor 色阶一致，可折叠到底边） */
  .map-legend {
    position: absolute; left: 12px; bottom: 12px; z-index: 15;
    width: 106px; padding: 6px 8px 7px; box-sizing: border-box;
    background: var(--bg-card); border: 1px solid var(--border-strong);
    border-radius: 8px; box-shadow: 0 6px 18px rgba(0,0,0,0.22);
    font-size: 11px; color: var(--text-sub);
  }
  .map-legend.collapsed { display: none; }
  .map-legend-head { display: flex; align-items: center; justify-content: space-between; height: 15px; margin-bottom: 4px; font-size: 11px; font-weight: 700; color: var(--text-main); line-height: 15px; }
  .map-legend-toggle { width: 16px; height: 16px; padding: 0; border: none; background: transparent; color: var(--text-sub); cursor: pointer; display: flex; align-items: center; justify-content: center; }
  .map-legend-toggle:hover { color: var(--text-main); }
  .map-legend-row { display: flex; align-items: center; gap: 6px; height: 15px; font-size: 11px; line-height: 15px; color: var(--text-sub); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .map-legend-bar { width: 14px; height: 4px; border-radius: 2px; flex: none; display: block; }
  .map-legend-tab {
    position: absolute; left: 12px; bottom: 12px; z-index: 15;
    display: none; align-items: center; gap: 5px; height: 22px; padding: 0 8px;
    border: 1px solid var(--border-strong); border-radius: 6px;
    background: var(--bg-card); color: var(--text-main); font-size: 11px; cursor: pointer;
    box-shadow: 0 6px 18px rgba(0,0,0,0.22);
  }
  .map-legend-tab:hover { color: var(--accent-green); }
  .map-legend.above-dock, .map-legend-tab.above-dock { bottom: 84px; }

  /* 右上角悬浮行程详情卡 */
  .detail-card {
    position: absolute; top: 14px; right: 16px; width: 312px; z-index: 14;
    max-height: calc(100vh - 144px); overflow-y: auto;
    background: var(--bg-card); border: 1px solid var(--border-strong);
    border-radius: 14px; padding: 14px 15px;
    box-shadow: 0 14px 36px rgba(0,0,0,0.34);
    backdrop-filter: blur(8px);
  }
  .detail-card::-webkit-scrollbar { width: 4px; }
  .detail-card::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.16); border-radius: 2px; }
  .detail-card.hidden { display: none; }
  .detail-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 9px; }
  .detail-title { font-size: 15px; font-weight: 700; }
  .detail-close {
    width: 24px; height: 24px; border: none; border-radius: 6px;
    background: transparent; color: var(--text-sub); font-size: 16px; cursor: pointer;
  }
  .detail-close:hover { background: var(--bg-hover); color: var(--text-main); }
  .detail-route-box {
    background: rgba(255,255,255,0.055); border-radius: 9px;
    padding: 8px 10px; font-size: 12.5px; color: #dbe2eb;
    line-height: 1.45; margin-bottom: 11px; word-break: break-all;
  }
  .detail-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px 10px; margin-bottom: 11px; }
  .metric-lbl { font-size: 11px; color: var(--text-sub); margin-bottom: 2px; white-space: nowrap; }
  .metric-val { font-size: 14.5px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .metric-val small { font-size: 10px; font-weight: 500; color: var(--text-sub); white-space: nowrap; }
  #dtPer100 { white-space: normal; line-height: 1.2; }
  .bat-section { margin-bottom: 11px; }
  .bat-section.hidden { display: none; }
  .ec-section { margin-bottom: 11px; }
  .ec-section.hidden { display: none; }
  .ec-bar-track {
    height: 6px; width: 100%; border-radius: 999px; overflow: hidden;
    background: rgba(255,255,255,0.08); display: flex; gap: 1.5px; margin-bottom: 7px;
  }
  .ec-seg-drive { background: #00c853; height: 100%; transition: width 0.24s ease; }
  .ec-seg-ac { background: #f59e0b; height: 100%; transition: width 0.24s ease; }
  .ec-seg-other { background: #94a3b8; height: 100%; transition: width 0.24s ease; }
  .ec-legend {
    display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px;
    font-size: 11px; color: var(--text-sub); font-variant-numeric: tabular-nums;
  }
  .ec-legend-item { display: flex; flex-direction: column; gap: 1px; }
  .ec-legend-lbl { display: flex; align-items: center; gap: 4px; font-size: 10.5px; color: var(--text-sub); }
  .ec-legend-val { font-size: 12.5px; font-weight: 700; color: var(--text-main); white-space: nowrap; }
  .ec-legend-pct { font-size: 10.5px; font-weight: 500; color: var(--text-muted); margin-left: 3px; }
  .bat-divider {
    display: flex; align-items: center; gap: 8px; margin: 2px 0 9px;
    font-size: 11px; color: var(--text-muted); letter-spacing: 0.4px;
  }
  .bat-divider::before, .bat-divider::after {
    content: ""; flex: 1; height: 1px; background: var(--border-soft);
  }
  .thermal-badge {
    font-size: 10px; padding: 1px 6px; border-radius: 999px;
    background: rgba(245, 158, 11, 0.16); color: var(--accent-warn);
    border: 1px solid rgba(245, 158, 11, 0.42); font-weight: 600;
  }
  .thermal-badge.hidden { display: none; }
  .bat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 9px 12px; margin-bottom: 9px; }
  .bat-spark-wrap {
    background: rgba(255,255,255,0.035); border: 1px solid var(--border-soft);
    border-radius: 9px; padding: 6px 8px 5px; margin-bottom: 8px;
  }
  .bat-spark-Wrap-hidden { display: none; }
  .bat-spark-head {
    display: flex; align-items: center; justify-content: space-between;
    font-size: 10.5px; color: var(--text-sub); margin-bottom: 4px;
    font-variant-numeric: tabular-nums;
  }
  .spark-legend { display: flex; align-items: center; gap: 8px; }
  .spark-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 3px; vertical-align: middle; }
  #dtSparkCanvas { width: 100%; height: 48px; display: block; cursor: ew-resize; touch-action: none; }
  .bat-live-box {
    background: rgba(255,255,255,0.055); border: 1px solid rgba(255,255,255,0.07);
    border-radius: 10px; padding: 8px 9px;
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .bat-live-grid {
    flex: 1; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 5px 6px; font-size: 11px; color: var(--text-sub);
    font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .bat-live-grid b { color: var(--text-main); font-weight: 700; margin-left: 2px; }
  .bat-live-grid b.regen { color: #4ade80; }
  .bat-replay-btn {
    border: 1px solid rgba(0, 200, 83, 0.45); background: rgba(0, 200, 83, 0.14);
    color: #4ade80; border-radius: 7px; padding: 5px 8px; font-size: 11.5px;
    font-weight: 700; cursor: pointer; flex-shrink: 0; transition: background 0.14s;
  }
  .bat-replay-btn:hover { background: rgba(0, 200, 83, 0.24); }
  .detail-foot {
    padding-top: 9px; border-top: 1px solid var(--border-soft);
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11.5px; color: var(--text-muted);
  }
  .del-link { background: none; border: none; color: var(--text-muted); font-size: 11.5px; cursor: pointer; }
  .del-link:hover { color: var(--accent-red); }
  .detail-foot-actions { display: flex; align-items: center; gap: 12px; }
  .stop-link { background: none; border: none; color: #4ade80; font-size: 11.5px; font-weight: 700; cursor: pointer; }
  .stop-link:hover { color: #22c55e; }

  /* 底部悬浮回放控制坞 */
  .playback-dock {
    position: absolute; left: 18px; right: 18px; bottom: 16px; z-index: 14;
    max-width: 960px; margin: 0 auto;
    background: var(--bg-card); border: 1px solid var(--border-strong);
    border-radius: 14px; padding: 9px 14px;
    display: flex; align-items: center; gap: 12px;
    box-shadow: 0 14px 36px rgba(0,0,0,0.35); backdrop-filter: blur(8px);
  }
  .playback-dock.hidden { display: none; }
  .play-btn {
    width: 36px; height: 36px; border-radius: 50%; border: none; flex-shrink: 0;
    background: var(--accent-green); color: #0b140e; font-size: 14px; font-weight: 700; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }
  .play-btn:hover { opacity: 0.92; }
  .timeline-wrap { flex: 1; display: flex; flex-direction: column; gap: 3px; min-width: 90px; }
  #scrubRange { width: 100%; accent-color: var(--accent-green); cursor: pointer; height: 4px; }
  .time-row { display: flex; justify-content: space-between; font-size: 11px; color: var(--text-sub); font-variant-numeric: tabular-nums; }
  .live-readout { display: flex; align-items: center; gap: 12px; font-size: 12px; color: var(--text-sub); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .live-readout b { color: var(--text-main); font-size: 13px; margin-left: 3px; }
  .speed-pills { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .spd-pill {
    height: 26px; padding: 0 8px; border-radius: 6px; border: 1px solid transparent;
    background: transparent; color: var(--text-sub); font-size: 11.5px; cursor: pointer;
  }
  .spd-pill:hover { background: var(--bg-inset); color: var(--text-main); }
  .spd-pill.active { background: rgba(0,200,83,0.18); border-color: rgba(0,200,83,0.52); color: #4ade80; font-weight: 700; }

  .map-toast {
    position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
    background: var(--bg-card); border: 1px solid var(--border-strong);
    padding: 12px 20px; border-radius: 12px; font-size: 13px; color: var(--text-sub);
    pointer-events: none; z-index: 11; display: none;
  }

  /* 高对比度实色弹窗（严格遵循设计规范：弹窗不透明防背景杂光干扰阅读） */
  .modal-backdrop {
    position: fixed; inset: 0; z-index: 120;
    background: rgba(0, 0, 0, 0.62);
    display: none; align-items: center; justify-content: center; padding: 18px;
  }
  .modal-backdrop.open { display: flex; }
  .modal-box {
    width: 100%; max-width: 720px; max-height: 84vh;
    background: #171c24; border: 1px solid var(--border-strong);
    border-radius: 18px; display: flex; flex-direction: column; overflow: hidden;
    box-shadow: 0 24px 64px rgba(0,0,0,0.65);
  }
  .modal-header {
    padding: 15px 20px; border-bottom: 1px solid var(--border-soft);
    display: flex; align-items: center; justify-content: space-between;
  }
  .modal-header h3 { font-size: 15.5px; font-weight: 700; }
  .modal-body { padding: 16px 20px; overflow-y: auto; font-size: 13px; line-height: 1.55; }
  .data-table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
  .data-table th { text-align: left; padding: 9px 10px; color: var(--text-sub); border-bottom: 1px solid var(--border-strong); font-weight: 600; }
  .data-table td { padding: 9px 10px; border-bottom: 1px solid var(--border-soft); }
  .tag-fast { color: var(--accent-warn); font-weight: 600; }
  .tag-slow { color: var(--accent-green); font-weight: 600; }
  #chargeModal .modal-box { max-width: 1180px; }
  #officialStatsModal .modal-box { max-width: min(96vw, 1500px); height: min(92vh, 980px); max-height: none; }
  #officialStatsFrame { width: 100%; height: 100%; flex: 1; border: 0; display: block; background: #0f1318; }
  #overlayModal .modal-box { max-width: min(96vw, 980px); height: min(88vh, 820px); max-height: none; }
  .ov-body { padding: 14px 18px; display: flex; flex-direction: column; gap: 12px; min-height: 0; flex: 1; }
  .ov-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border: 1px solid var(--border-soft); border-radius: 10px; background: rgba(255,255,255,0.03); font-size: 12px; }
  .ov-toolbar label { color: var(--text-sub); display: inline-flex; align-items: center; gap: 5px; }
  .ov-toolbar input[type=date] { height: 28px; padding: 0 7px; border-radius: 6px; border: 1px solid var(--border-strong); background: rgba(0,0,0,0.3); color: var(--text-main); font-size: 12px; }
  .ov-quick { display: inline-flex; gap: 4px; flex-wrap: wrap; }
  .ov-quick button, .ov-act { height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid var(--border-strong); background: rgba(255,255,255,0.05); color: var(--text-main); cursor: pointer; font-size: 11.5px; }
  .ov-quick button.on, .ov-act:hover { border-color: rgba(56,189,248,0.5); color: #7dd3fc; background: rgba(56,189,248,0.12); }
  .ov-list { flex: 1; min-height: 180px; overflow-y: auto; border: 1px solid var(--border-soft); border-radius: 10px; background: rgba(0,0,0,0.18); }
  .ov-day-head { position: sticky; top: 0; padding: 6px 12px; background: #1b222c; color: var(--text-sub); font-size: 11.5px; font-weight: 600; border-bottom: 1px solid var(--border-soft); display: flex; justify-content: space-between; }
  .ov-row { display: flex; align-items: center; gap: 10px; padding: 7px 12px; border-bottom: 1px solid var(--border-soft); cursor: pointer; font-size: 12.5px; }
  .ov-row:hover { background: rgba(255,255,255,0.04); }
  .ov-row.checked { background: rgba(56,189,248,0.08); }
  .ov-row.disabled { opacity: 0.45; cursor: not-allowed; }
  .ov-row input[type=checkbox] { width: 15px; height: 15px; accent-color: #38bdf8; cursor: pointer; flex: none; }
  .ov-row-time { color: var(--text-sub); font-variant-numeric: tabular-nums; width: 96px; flex: none; }
  .ov-row-route { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ov-row-dist { color: var(--text-sub); font-variant-numeric: tabular-nums; flex: none; }
  .ov-empty { padding: 36px 12px; text-align: center; color: var(--text-sub); font-size: 12.5px; }
  .ov-footer { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 18px; border-top: 1px solid var(--border-soft); }
  .ov-summary { font-size: 12.5px; color: var(--text-sub); }
  .ov-summary b { color: #7dd3fc; font-size: 14px; }
  .ov-warn { color: var(--accent-warn); font-size: 11.5px; }
  .ov-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
  .ov-primary { height: 34px; padding: 0 18px; border: 0; border-radius: 8px; background: #38bdf8; color: #081018; font-size: 12.5px; font-weight: 700; cursor: pointer; }
  .ov-primary:disabled { opacity: 0.45; cursor: not-allowed; }
  .ov-progress { display: none; flex-direction: column; gap: 6px; padding: 10px 18px; border-top: 1px solid var(--border-soft); background: rgba(56,189,248,0.06); }
  .ov-progress.show { display: flex; }
  .ov-progress-text { display: flex; justify-content: space-between; font-size: 12px; color: var(--text-main); }
  .ov-progress-bar { height: 6px; border-radius: 3px; background: rgba(255,255,255,0.1); overflow: hidden; }
  .ov-progress-fill { height: 100%; width: 0; border-radius: 3px; background: #38bdf8; transition: width 0.15s; }
  .charge-month-row > td { padding: 11px 8px 7px; background: rgba(255,255,255,0.02); border-bottom: 1px solid var(--border-soft); white-space: normal; }
  .charge-month-inner { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; cursor: pointer; user-select: none; }
  .charge-month-row:hover > td { background: rgba(255,255,255,0.05); }
  .charge-month-caret { display: inline-block; width: 11px; font-size: 10px; color: var(--text-sub); transition: transform 0.16s ease; }
  .charge-month-caret.open { transform: rotate(90deg); color: #4ade80; }
  .charge-month-title { font-size: 12.5px; font-weight: 700; color: var(--text-main); }
  .charge-month-sum { margin-left: auto; color: var(--text-sub); font-size: 11.5px; font-variant-numeric: tabular-nums; }
  .health-month-row > td { padding: 9px 10px 6px; }
  .charge-cross-month { display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 600; color: var(--accent-blue); background: rgba(56,189,248,0.12); border: 1px solid rgba(56,189,248,0.32); vertical-align: 1px; }
  .charge-summary { cursor: pointer; transition: background 0.12s; }
  .charge-summary:hover { background: rgba(255,255,255,0.05); }
  .charge-summary.open { background: rgba(0,200,83,0.08); }
  .charge-caret { display: inline-block; width: 14px; color: var(--text-sub); font-size: 10px; transition: transform 0.15s; }
  .charge-summary.open .charge-caret { transform: rotate(90deg); color: var(--accent-green); }
  .charge-time-cell { white-space: nowrap; font-weight: 600; color: var(--text-main); }
  .charge-price-b { color: var(--accent-green); font-weight: 700; }
  .charge-price-unset { color: var(--accent-warn); font-weight: 600; }
  .charge-manual-tag { display: inline-block; margin-left: 4px; padding: 1px 5px; border-radius: 4px; font-size: 10px; background: rgba(245,158,11,0.14); color: var(--accent-warn); border: 1px solid rgba(245,158,11,0.35); }
  .charge-detail-row > td { padding: 0 0 14px; background: rgba(0,0,0,0.16); }
  .charge-detail-inner { margin: 0 8px; padding: 13px 14px; border: 1px solid var(--border-soft); border-radius: 10px; background: rgba(255,255,255,0.025); }
  .charge-detail-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; font-size: 12.5px; }
  .charge-bill-bar { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; padding: 9px 11px; border: 1px solid var(--border-soft); border-radius: 8px; background: rgba(255,255,255,0.045); margin-bottom: 11px; font-size: 12px; }
  .charge-bill-bar input[type=number] { width: 88px; padding: 5px 8px; border-radius: 6px; border: 1px solid var(--border-strong); background: rgba(0,0,0,0.3); color: var(--text-main); font-size: 12px; font-variant-numeric: tabular-nums; }
  .charge-mini-btn { padding: 5px 11px; border-radius: 6px; cursor: pointer; font-size: 11.5px; font-weight: 700; background: rgba(0,200,83,0.16); color: #4ade80; border: 1px solid rgba(0,200,83,0.4); }
  .charge-mini-btn.ghost { background: rgba(255,255,255,0.05); color: var(--text-sub); border: 1px solid var(--border-strong); }
  .charge-bill-result { margin-left: auto; color: var(--text-sub); }
  .charge-bill-result b { color: var(--accent-green); font-size: 14px; margin-left: 4px; }
  .charge-bill-hint { flex-basis: 100%; font-size: 11px; color: var(--text-sub); opacity: 0.85; }
  .charge-curve-box { position: relative; background: rgba(0,0,0,0.22); border: 1px solid var(--border-soft); border-radius: 8px; padding: 8px 6px 4px; }
  .charge-curve-box svg { width: 100%; height: auto; display: block; }
  .charge-curve-tip { position: absolute; pointer-events: none; display: none; z-index: 6; padding: 6px 9px; border-radius: 6px; border: 1px solid var(--border-strong); background: #0f1318; color: var(--text-main); font-size: 11px; white-space: nowrap; box-shadow: 0 6px 18px rgba(0,0,0,0.45); }
  .charge-curve-legend { display: flex; flex-wrap: wrap; gap: 6px 14px; align-items: center; color: var(--text-sub); font-size: 11px; margin: 7px 0 2px; }
  .charge-curve-legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
  .charge-detail-fields { display: flex; flex-wrap: wrap; gap: 5px 14px; margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--border-soft); color: var(--text-sub); font-size: 11.5px; }
  .charge-detail-fields b { color: var(--text-main); font-weight: 600; }
  .charge-empty-curve { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; min-height: 128px; border: 1px dashed var(--border-strong); border-radius: 8px; color: var(--text-sub); font-size: 12px; text-align: center; padding: 10px; }
  .charge-empty-curve small { font-size: 11px; color: var(--text-sub); opacity: 0.82; max-width: 560px; }
  #pricingModal .modal-box { max-width: 720px; }
  .pricing-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 9px 0; }
  .pricing-field { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 1px solid var(--border-soft); border-radius: 8px; background: rgba(255,255,255,0.045); font-size: 12px; color: var(--text-sub); }
  .pricing-field input { width: 86px; padding: 5px 7px; border-radius: 6px; border: 1px solid var(--border-strong); background: rgba(0,0,0,0.3); color: var(--text-main); font-size: 12px; font-variant-numeric: tabular-nums; }
  .pricing-seg { display: inline-flex; padding: 3px; gap: 3px; border: 1px solid var(--border-soft); border-radius: 8px; background: rgba(255,255,255,0.045); }
  .pricing-seg button { border: 0; background: transparent; color: var(--text-sub); padding: 5px 13px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 600; }
  .pricing-seg button.on { background: rgba(0,200,83,0.16); color: #4ade80; }
  .pricing-periods { display: flex; flex-direction: column; gap: 7px; margin: 9px 0; }
  .pricing-period { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border: 1px solid var(--border-soft); border-radius: 8px; background: rgba(255,255,255,0.045); font-size: 12px; color: var(--text-sub); }
  .pricing-period input { width: 82px; padding: 5px 7px; border-radius: 6px; border: 1px solid var(--border-strong); background: rgba(0,0,0,0.3); color: var(--text-main); font-size: 12px; }
  .pricing-del { border: 0; background: transparent; color: var(--text-sub); cursor: pointer; font-size: 15px; }
  .pricing-del:hover { color: var(--accent-red); }
  .pricing-primary { padding: 8px 15px; border: 0; border-radius: 7px; background: var(--accent-green); color: #0b140e; font-size: 12.5px; font-weight: 700; cursor: pointer; }
  .pricing-msg { font-size: 12px; color: #4ade80; }
  .pricing-err { font-size: 12px; color: var(--accent-red); min-height: 18px; }
  .pricing-note { font-size: 11.5px; color: var(--text-sub); margin: 6px 0 10px; }
  #vehicleModal .modal-box { max-width: 760px; }
  .vm-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border: 1px solid var(--border-soft); border-radius: 10px; background: rgba(255,255,255,0.035); margin-bottom: 14px; flex-wrap: wrap; }
  .vm-head-title { font-size: 13.5px; font-weight: 700; }
  .vm-head-sub { font-size: 11.5px; color: var(--text-sub); margin-top: 2px; }
  .vm-badge { font-size: 11.5px; padding: 3px 9px; border-radius: 999px; background: rgba(245,158,11,0.14); color: #fbbf24; border: 1px solid rgba(245,158,11,0.3); }
  .vm-badge.ok { background: rgba(0,200,83,0.14); color: #4ade80; border-color: rgba(0,200,83,0.32); }
  .vm-section { margin-bottom: 15px; }
  .vm-section-title { font-size: 12.5px; font-weight: 600; margin-bottom: 3px; }
  .vm-section-sub { font-size: 11.5px; color: var(--text-sub); margin-bottom: 8px; }
  .vm-grid3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  .vm-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .vm-field { display: flex; flex-direction: column; gap: 5px; }
  .vm-field label { font-size: 11.5px; color: var(--text-sub); }
  .vm-field select, .vm-field input[type=number] { width: 100%; height: 32px; padding: 0 9px; border-radius: 7px; border: 1px solid var(--border-strong); background: rgba(0,0,0,0.3); color: var(--text-main); font-size: 12.5px; font-variant-numeric: tabular-nums; }
  .vm-packs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin-top: 9px; }
  .vm-pack { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px; border-radius: 9px; border: 1px solid var(--border-soft); background: rgba(255,255,255,0.035); cursor: pointer; font-size: 12.5px; }
  .vm-pack:hover { border-color: var(--border-strong); }
  .vm-pack.on { border: 1.5px solid rgba(0,200,83,0.65); background: rgba(0,200,83,0.11); }
  .vm-pack b { font-weight: 600; white-space: nowrap; }
  .vm-eff { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 11px; border-radius: 8px; background: rgba(255,255,255,0.045); border: 1px solid var(--border-soft); font-size: 12px; }
  .vm-eff input { width: 66px; height: 28px; padding: 0 6px; border-radius: 6px; border: 1px solid var(--border-strong); background: rgba(0,0,0,0.3); color: var(--text-main); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; }
  .vm-preview { padding: 10px 12px; border-radius: 9px; background: rgba(56,189,248,0.08); border: 1px solid rgba(56,189,248,0.22); font-size: 12px; line-height: 1.65; color: var(--text-main); }
  .vm-preview small { display: block; color: var(--text-sub); font-size: 11px; margin-bottom: 4px; }
  .vm-options { display: flex; flex-direction: column; gap: 5px; font-size: 12px; margin: 12px 0; }
  .vm-options label { display: flex; align-items: center; gap: 7px; cursor: pointer; }
  .vm-options small { color: var(--text-sub); font-size: 11px; padding-left: 23px; }
  .vm-actions { display: flex; justify-content: flex-end; align-items: center; gap: 10px; margin-top: 14px; }
  .vm-msg { font-size: 12px; color: #4ade80; margin-right: auto; }
  .vm-msg.err { color: var(--accent-red); }
  @media (max-width: 620px) { .vm-grid3, .vm-grid2, .vm-packs { grid-template-columns: 1fr; } }

  .admin-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 13px; }
  .storage-panel {
    background: #12171f; border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px; padding: 12px 14px; margin-bottom: 13px;
    display: flex; flex-direction: column; gap: 10px;
  }
  .sp-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12.5px; flex-wrap: wrap; }
  .sp-title { font-weight: 700; color: var(--text-main); display: flex; align-items: center; gap: 7px; }
  .sp-sub-tag {
    font-size: 10.5px; font-weight: 500; padding: 1px 7px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.06); color: var(--text-sub);
  }
  .sp-pct { font-size: 12px; font-weight: 700; color: #4ade80; font-variant-numeric: tabular-nums; }
  .sp-pct.warn { color: var(--accent-warn); }
  .sp-bar-track {
    height: 7px; width: 100%; border-radius: 999px;
    background: rgba(255, 255, 255, 0.08); overflow: hidden; display: flex;
  }
  .sp-bar-db { background: var(--accent-green); height: 100%; transition: width 0.24s ease; }
  .sp-bar-other { background: rgba(255, 255, 255, 0.28); height: 100%; transition: width 0.24s ease; }
  .sp-bar-other.warn { background: var(--accent-warn); }
  .sp-metrics { display: grid; grid-template-columns: repeat(4, 1fr); gap: 9px; font-variant-numeric: tabular-nums; }
  .spm-item {
    background: rgba(255, 255, 255, 0.035); border: 1px solid rgba(255, 255, 255, 0.06);
    border-radius: 9px; padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; min-width: 0;
  }
  .spm-lbl { font-size: 11px; color: var(--text-sub); display: flex; align-items: center; gap: 4px; white-space: nowrap; }
  .spm-dot { width: 6px; height: 6px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
  .spm-val { font-size: 14px; font-weight: 700; color: var(--text-main); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .spm-val.good { color: #4ade80; }
  .spm-val.warn { color: #fbbf24; }
  .spm-hint { font-size: 10.5px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  @media (max-width: 640px) { .sp-metrics { grid-template-columns: repeat(2, 1fr); } }
  .admin-pre {
    background: #0d1117; border: 1px solid var(--border-soft); border-radius: 10px;
    padding: 12px; font-family: Consolas, Monaco, monospace; font-size: 12px;
    max-height: 230px; overflow: auto; white-space: pre-wrap; word-break: break-all; color: #c9d1d9;
  }
  .import-box { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border-soft); display: flex; flex-direction: column; gap: 8px; }

  @media (max-width: 1580px) and (min-width: 821px) {
    .topbar { flex-wrap: wrap; padding: 7px 16px; row-gap: 6px; }
    .top-right { display: contents; }
    .brand-left { order: 1; }
    .top-actions { order: 2; margin-left: auto; }
    .top-stats {
      order: 3; width: 100%; padding-top: 6px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      flex-wrap: wrap; row-gap: 5px; justify-content: space-between;
    }
    .stat-live-loc b { max-width: 240px; }
  }

  @media (max-width: 820px) {
    .menu-toggle { display: flex; }
    .top-stats { display: none; }
    .sidebar {
      position: absolute; left: 0; top: 0; bottom: 0;
      transform: translateX(-100%); transition: transform 0.22s ease;
      box-shadow: 12px 0 32px rgba(0,0,0,0.5);
    }
    .sidebar.mobile-open { transform: translateX(0); }
    .detail-card { width: 268px; max-height: calc(100vh - 130px); padding: 12px; top: 10px; right: 10px; }
    .bat-live-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .live-readout { display: none; }
    .playback-dock { left: 10px; right: 10px; bottom: 10px; padding: 8px 10px; gap: 8px; }
  }
</style>
</head>
<body>

<!-- 1. 首屏微晶密码门禁（未验证 API_SECRET 前页面零车辆与行程数据） -->
<div id="lockOverlay"__LOCK_OVERLAY_ATTRS__>
  <div class="lock-card">
    <div class="lock-title">
      <span class="lock-dot"></span>
      <span>行程轨迹工作台</span>
    </div>
    <div class="lock-desc">
      私有云端采集节点（__PLATFORM_BADGE__）。所有行车路线与充电账单均受 <code>API_SECRET</code> 加密保护，请输入管理密码解锁看板。
    </div>
    <form id="unlockForm">
      <input id="secretField" class="lock-input" type="password" autocomplete="current-password" placeholder="请输入管理密码 (API_SECRET)" required />
      <div class="lock-row">
        <label><input id="rememberChk" type="checkbox" checked /> 本机浏览器记住解锁状态</label>
        <span>只读安全采集</span>
      </div>
      <button id="unlockBtn" class="lock-btn" type="submit">解锁进入工作台</button>
      <div id="lockErr" class="lock-err"></div>
    </form>
  </div>
</div>

<!-- 2. 解锁后主工作台 -->
<div id="appShell"__APP_SHELL_ATTRS__>
  <header class="topbar">
    <div class="brand-left">
      <button id="menuBtn" class="menu-toggle" type="button" title="展开/收起行程列表">☰</button>
      <span id="pollerDot" class="status-dot"></span>
      <span class="brand-name">行程轨迹</span>
      <span id="roleBadge" class="role-badge">连接中...</span>
    </div>
    <div class="top-right">
      <div class="top-stats">
        <div id="liveVehicleStats" class="top-live-group" style="display:none;">
          <span id="statLocChip" class="stat-live-loc" title="车辆实时位置">📍 <b id="statLiveLoc">--</b></span>
          <span id="statLiveSocWrap"><span id="statLiveSocLbl">电量</span> <b id="statLiveSoc">--</b></span>
          <span id="statLiveTempWrap" style="display:none;">车内 <b id="statLiveTemp">--</b></span>
          <span id="statLiveOdoWrap" style="display:none;">总里程 <b id="statLiveOdo">--</b></span>
          <span id="statLiveGuardWrap" class="stat-guard-chip" style="display:none;"><b id="statLiveGuard">--</b></span>
          <i class="top-stats-divider" aria-hidden="true"></i>
        </div>
        <div class="top-cum-group">
          <span title="云端已采集记录的行程总次数与累计轨迹里程">行程 <b id="statTrips">0 次 / 0.0 km</b></span>
          <span title="本月已采集记录的行程轨迹里程">本月 <b id="statMonthKm">0.0 km</b></span>
          <span>充电 <b id="statCharge">-</b></span>
          <span id="statStorageWrap" class="stat-storage-chip" style="display:none;" title="点击查看存储空间详情">存储 <b id="statStorage">-</b></span>
        </div>
      </div>
      <div class="top-actions">
        <button id="btnOverlay" class="pill-btn" type="button">轨迹叠加</button>
        <button id="btnOfficialStats" class="pill-btn" type="button">官方统计</button>
        <button id="btnChargeModal" class="pill-btn" type="button">充电记录</button>
        <button id="btnVehicleModal" class="pill-btn" type="button">车型管理</button>
        <button id="btnHealthModal" class="pill-btn" type="button">驻车/健康</button>
        <button id="btnAdminModal" class="pill-btn" type="button">运维管理</button>
        <button id="btnRefresh" class="pill-btn" type="button">刷新</button>
        <button id="btnLock" class="pill-btn" type="button" title="清除本机解锁缓存并锁屏">锁屏</button>
      </div>
    </div>
  </header>

  <div class="workspace">
    <!-- 左侧行程列表 -->
    <aside id="sidebar" class="sidebar">
      <div id="sideControls" class="side-controls">
        <input id="searchInput" class="search-box" type="search" placeholder="搜索地名 / 日期（如 2026-12 或 12月17日）" />
        <div class="filter-tabs" id="rangeTabs">
          <button id="btnAllYears" class="filter-tab active" data-days="0" type="button">全部</button>
          <button class="filter-tab" data-days="1" type="button">今天</button>
          <button class="filter-tab" data-days="7" type="button">7 天</button>
          <button class="filter-tab" data-days="30" type="button">30 天</button>
        </div>
        <div id="yearDropdown" class="year-dropdown" role="menu"></div>
      </div>
      <div id="tripList" class="trip-list"></div>
    </aside>

    <!-- 右侧高德矢量地图与回放舞台 -->
    <main class="map-stage">
      <canvas id="mapCanvas"></canvas>

      <div class="map-tools">
        <button id="btnZoomIn" class="map-tool-btn" type="button" title="放大">+</button>
        <button id="btnZoomOut" class="map-tool-btn" type="button" title="缩小">−</button>
        <button id="btnFit" class="map-tool-btn" type="button" title="居中适配整段轨迹" style="font-size:14px;">⊡</button>
        <button id="btnFollowCar" class="map-tool-btn" type="button" title="回放时镜头自动跟随车辆" style="font-size:13px;">➤</button>
        <button id="btnMapTheme" class="map-tool-btn" type="button" title="切换浅色/深色地图底图" style="font-size:13px;">☀</button>
        <button id="btnMapSat" class="map-tool-btn" type="button" title="切换卫星地图底图" style="font-size:11px;">卫星</button>
      </div>

      <!-- 地图左下角紧凑车速图例（与 speedColor 速度色阶一致，可折叠到底边） -->
      <div id="mapLegend" class="map-legend" aria-label="车速图例">
        <div class="map-legend-head">
          <span id="mapLegendTitle">车速 (km/h)</span>
          <button id="btnLegendCollapse" class="map-legend-toggle" type="button" title="收起图例" aria-label="收起图例">
            <svg width="9" height="5" viewBox="0 0 9 5"><path d="M1 1L4.5 4L8 1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
          </button>
        </div>
        <div id="mapLegendSpeed">
          <div class="map-legend-row"><span class="map-legend-bar" style="background:#ef4444;"></span>0 ~ 15</div>
          <div class="map-legend-row"><span class="map-legend-bar" style="background:#f59e0b;"></span>15 ~ 30</div>
          <div class="map-legend-row"><span class="map-legend-bar" style="background:#22c55e;"></span>30 ~ 55</div>
          <div class="map-legend-row"><span class="map-legend-bar" style="background:#16a34a;"></span>55 ~ 95</div>
          <div class="map-legend-row"><span class="map-legend-bar" style="background:#15803d;"></span>&gt; 95</div>
        </div>
      </div>
      <button id="mapLegendTab" class="map-legend-tab" type="button" title="展开车速图例" aria-label="展开车速图例">
        车速图例<svg width="9" height="5" viewBox="0 0 9 5"><path d="M1 4L4.5 1L8 4" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>
      </button>

      <div id="mapToast" class="map-toast">正在加载轨迹点...</div>

      <!-- 右上角悬浮行程详情卡 -->
      <section id="detailCard" class="detail-card hidden">
        <div class="detail-head">
          <div id="dtTitle" class="detail-title">--:-- 的行程</div>
          <button id="dtClose" class="detail-close" type="button" title="收起详情卡">×</button>
        </div>
        <div id="dtRoute" class="detail-route-box">-- → --</div>
        <div class="detail-grid">
          <div><div class="metric-lbl">里程</div><div id="dtDist" class="metric-val">-- km</div></div>
          <div><div class="metric-lbl">时长</div><div id="dtDur" class="metric-val">-- 分钟</div></div>
          <div><div class="metric-lbl">静止等待</div><div id="dtIdleWait" class="metric-val">--</div></div>
          <div><div class="metric-lbl">平均速度</div><div id="dtAvgSpd" class="metric-val">-- km/h</div></div>
          <div><div class="metric-lbl">最高速度</div><div id="dtMaxSpd" class="metric-val">-- km/h</div></div>
          <div><div class="metric-lbl">SOC 消耗</div><div id="dtSocUsed" class="metric-val">--</div></div>
          <div><div class="metric-lbl">预估费用</div><div id="dtEstCost" class="metric-val">--</div></div>
          <div><div class="metric-lbl">采样比率</div><div id="dtSampleRatio" class="metric-val">--</div></div>
          <div><div class="metric-lbl">估算耗电</div><div id="dtEstEc" class="metric-val">-- kWh</div></div>
          <div><div class="metric-lbl">百公里电耗</div><div id="dtPer100" class="metric-val">--</div></div>
          <div><div class="metric-lbl">起始表显续航</div><div id="dtStartRange" class="metric-val">-- km</div></div>
          <div><div class="metric-lbl">结束表显续航</div><div id="dtEndRange" class="metric-val">-- km</div></div>
          <div><div class="metric-lbl">CLTC 起始表显续航</div><div id="dtStartCltcRange" class="metric-val">-- km</div></div>
          <div><div class="metric-lbl">CLTC 结束表显续航</div><div id="dtEndCltcRange" class="metric-val">-- km</div></div>
          <div><div class="metric-lbl">续航达成率</div><div id="dtRangeRate" class="metric-val">--</div></div>
          <div><div class="metric-lbl">CLTC 续航达成率</div><div id="dtCltcRangeRate" class="metric-val">--</div></div>
        </div>

        <!-- 原厂三项分路能耗构成（行车 / 空调 / 其他 度电与占比条） -->
        <div id="dtEcSection" class="ec-section hidden">
          <div class="bat-divider"><span>能耗构成</span></div>
          <div class="ec-bar-track">
            <div id="dtEcSegDrive" class="ec-seg-drive" style="width:70%;"></div>
            <div id="dtEcSegAc" class="ec-seg-ac" style="width:15%;"></div>
            <div id="dtEcSegOther" class="ec-seg-other" style="width:15%;"></div>
          </div>
          <div class="ec-legend">
            <div class="ec-legend-item">
              <span class="ec-legend-lbl"><i class="spark-dot" style="background:#00c853;"></i>行车</span>
              <div class="ec-legend-val"><span id="dtEcDriveVal">--</span><span id="dtEcDrivePct" class="ec-legend-pct"></span></div>
            </div>
            <div class="ec-legend-item">
              <span class="ec-legend-lbl"><i class="spark-dot" style="background:#f59e0b;"></i>空调</span>
              <div class="ec-legend-val"><span id="dtEcAcVal">--</span><span id="dtEcAcPct" class="ec-legend-pct"></span></div>
            </div>
            <div class="ec-legend-item">
              <span class="ec-legend-lbl"><i class="spark-dot" style="background:#94a3b8;"></i>其他</span>
              <div class="ec-legend-val"><span id="dtEcOtherVal">--</span><span id="dtEcOtherPct" class="ec-legend-pct"></span></div>
            </div>
          </div>
        </div>

        <!-- 电池与热管理统计 + 迷你趋势曲线 + 回放实时电驱读数（旧行程无采样数据时自动隐藏） -->
        <div id="dtBatterySection" class="bat-section hidden">
          <div class="bat-divider">
            <span>电池与热管理</span>
            <span id="dtThermalBadge" class="thermal-badge hidden">预热激活</span>
          </div>
          <div class="bat-grid">
            <div><div class="metric-lbl">电压 均值</div><div id="dtVoltStat" class="metric-val">-- V</div></div>
            <div><div class="metric-lbl">电流 均值/峰</div><div id="dtCurrStat" class="metric-val">-- A</div></div>
            <div><div class="metric-lbl">电池温度 区间</div><div id="dtBatTempStat" class="metric-val">-- °C</div></div>
            <div><div class="metric-lbl">座舱温度 区间</div><div id="dtCabinTempStat" class="metric-val">-- °C</div></div>
          </div>
          <div id="dtSparkWrap" class="bat-spark-wrap">
            <div class="bat-spark-head">
              <span class="spark-legend">
                <span><i class="spark-dot" style="background:#00c853;"></i>功率</span>
                <span><i class="spark-dot" style="background:#f59e0b;"></i>电池温</span>
              </span>
              <span id="dtPwrPeakTxt">峰值 -- kW</span>
            </div>
            <canvas id="dtSparkCanvas" title="拖动曲线游标可联动定位地图轨迹点"></canvas>
          </div>
          <div class="bat-live-box">
            <div class="bat-live-grid">
              <span>电压 <b id="dtLiveVolt">--</b></span>
              <span>电流 <b id="dtLiveCurr">--</b></span>
              <span>功率 <b id="dtLivePwr">--</b></span>
              <span>电池 <b id="dtLiveBatTemp">--</b></span>
              <span>座舱 <b id="dtLiveCabinTemp">--</b></span>
              <span>时刻 <b id="dtLiveClock">--:--</b></span>
            </div>
            <button id="dtInlinePlayBtn" class="bat-replay-btn" type="button">回放</button>
          </div>
        </div>

        <div class="detail-foot">
          <span id="dtVin">车辆 --</span>
          <span class="detail-foot-actions">
            <button id="dtStopBtn" class="stop-link hidden" type="button">结束行程</button>
            <button id="dtDeleteBtn" class="del-link" type="button">删除记录</button>
          </span>
        </div>
      </section>

      <!-- 底部动态回放控制坞 -->
      <section id="playbackDock" class="playback-dock hidden">
        <button id="btnPlay" class="play-btn" type="button" title="播放/暂停轨迹回放">▶</button>
        <div class="timeline-wrap">
          <input id="scrubRange" type="range" min="0" max="1000" value="0" />
          <div class="time-row">
            <span id="timeCur">00:00</span>
            <span id="timeTotal">00:00</span>
          </div>
        </div>
        <div class="live-readout">
          <span>速度 <b id="liveSpd">0 km/h</b></span>
          <span>SOC <b id="liveSoc">--%</b></span>
          <span id="livePwrWrap" style="display:none;">功率 <b id="livePwr">-- kW</b></span>
          <span id="liveBatTempWrap" style="display:none;">电池 <b id="liveBatTemp">--°C</b></span>
        </div>
        <div class="speed-pills" id="speedPills">
          <button class="spd-pill" data-rate="5" type="button">×5</button>
          <button class="spd-pill" data-rate="15" type="button">×15</button>
          <button class="spd-pill active" data-rate="30" type="button">×30</button>
          <button class="spd-pill" data-rate="60" type="button">×60</button>
        </div>
      </section>
    </main>
  </div>
</div>

<!-- 3. 充电记录弹窗 -->
<div id="chargeModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>⚡ 充电记录账本</h3>
      <div style="display:flex;align-items:center;gap:8px">
        <button id="btnPricingModal" class="charge-mini-btn" type="button">⚙ 电价设置</button>
        <button id="btnAmapModal" class="charge-mini-btn" type="button">🗺 高德 Key</button>
        <button class="detail-close" data-close="chargeModal" type="button">×</button>
      </div>
    </div>
    <div id="chargeModalBody" class="modal-body">加载中...</div>
  </div>
</div>

<!-- 3a. 车型与电池容量管理弹窗 -->
<div id="vehicleModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>🚗 车型管理 · 电池容量与充电效率</h3>
      <button class="detail-close" data-close="vehicleModal" type="button">×</button>
    </div>
    <div id="vehicleModalBody" class="modal-body">加载中...</div>
  </div>
</div>

<!-- 3b. 交流慢充电价设置弹窗 -->
<div id="pricingModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>⚙ 交流慢充电价设置</h3>
      <button class="detail-close" data-close="pricingModal" type="button">×</button>
    </div>
    <div id="pricingModalBody" class="modal-body">加载中...</div>
  </div>
</div>

<!-- 3c. 高德 Web 服务 Key 设置弹窗 -->
<div id="amapModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>🗺 高德 Key 设置（魔搭端反查地址）</h3>
      <button class="detail-close" data-close="amapModal" type="button">×</button>
    </div>
    <div id="amapModalBody" class="modal-body">加载中...</div>
  </div>
</div>

<!-- 4. 驻车掉电与胎压电池健康弹窗 -->
<div id="healthModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>🛡️ 驻车待机/哨兵掉电 & 每日胎压温控快照</h3>
      <button class="detail-close" data-close="healthModal" type="button">×</button>
    </div>
    <div id="healthModalBody" class="modal-body">加载中...</div>
  </div>
</div>

<!-- 5. 运维管理弹窗 -->
<div id="adminModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>⚙️ 采集节点运行状态与运维管理</h3>
      <button class="detail-close" data-close="adminModal" type="button">×</button>
    </div>
    <div class="modal-body">
      <div class="admin-actions">
        <button id="admRefresh" class="pill-btn" type="button">刷新状态</button>
        <button id="admPollOnce" class="pill-btn" type="button">立即采样一次</button>
        <button id="admPause" class="pill-btn" type="button">暂停采集</button>
        <button id="admResume" class="pill-btn" type="button">恢复采集</button>
        <button id="admClearAuth" class="pill-btn" type="button" style="color:#fca5a5;">清空云端凭据</button>
      </div>
      <div id="admStoragePanel" class="storage-panel" style="display:none;">
        <div class="sp-head">
          <div class="sp-title">
            <span>存储空间状态</span>
            <span id="admSpBackend" class="sp-sub-tag">SQLite 持久盘</span>
          </div>
          <div id="admSpPct" class="sp-pct">--</div>
        </div>
        <div id="admSpBarWrap" class="sp-bar-track">
          <div id="admSpBarDb" class="sp-bar-db" style="width:0%;"></div>
          <div id="admSpBarOther" class="sp-bar-other" style="width:0%;"></div>
        </div>
        <div class="sp-metrics">
          <div class="spm-item">
            <div class="spm-lbl"><span class="spm-dot" style="background:#00c853;"></span>轨迹库数据</div>
            <div id="admSpDbVal" class="spm-val">--</div>
            <div id="admSpDbHint" class="spm-hint">--</div>
          </div>
          <div class="spm-item">
            <div class="spm-lbl"><span class="spm-dot" style="background:rgba(255,255,255,0.35);"></span>磁盘总已用</div>
            <div id="admSpUsedVal" class="spm-val">--</div>
            <div id="admSpTotalHint" class="spm-hint">--</div>
          </div>
          <div class="spm-item">
            <div class="spm-lbl">磁盘可用空间</div>
            <div id="admSpFreeVal" class="spm-val good">--</div>
            <div id="admSpFreeHint" class="spm-hint">--</div>
          </div>
          <div class="spm-item">
            <div class="spm-lbl">预计可继续记录</div>
            <div id="admSpEstYears" class="spm-val">--</div>
            <div class="spm-hint">按日均 1h 约 18MB/年</div>
          </div>
        </div>
      </div>
      <pre id="admOutput" class="admin-pre">点击上方按钮查看实时脱敏状态...</pre>
      <div class="import-box">
        <div style="font-size:12.5px;font-weight:600;color:var(--text-sub);">手动导入 / 更新零跑登录凭据（日常推荐直接在手机 App 点「同步凭据」）</div>
        <input id="admRawAuth" class="lock-input" style="height:36px;font-size:12.5px;" type="password" placeholder='{"accountId":"...","token":"...","refreshToken":"..."}' />
        <div style="display:flex;gap:8px;">
          <input id="admPhone" class="lock-input" style="height:36px;font-size:12.5px;" type="password" placeholder="手机号（可选）" />
          <input id="admVin" class="lock-input" style="height:36px;font-size:12.5px;" type="text" placeholder="指定 VIN（可选，默认首辆车）" />
          <button id="admImportBtn" class="pill-btn" style="height:36px;padding:0 16px;font-weight:600;" type="button">导入验证</button>
        </div>
      </div>
    </div>
  </div>
</div>

<!-- 5b. 官方统计弹窗（在当前页内嵌打开，不新开浏览器标签） -->
<div id="officialStatsModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>📊 官方统计 · 魔搭工作台</h3>
      <button id="btnOfficialStatsClose" class="detail-close" data-close="officialStatsModal" type="button">×</button>
    </div>
    <iframe id="officialStatsFrame" title="官方统计" src="about:blank"></iframe>
  </div>
</div>

<!-- 5c. 多次轨迹叠加弹窗（只读魔搭本地数据库，按车速着色叠加） -->
<div id="overlayModal" class="modal-backdrop">
  <div class="modal-box">
    <div class="modal-header">
      <h3>🗺️ 轨迹叠加 · 按车速着色</h3>
      <button id="btnOverlayClose" class="detail-close" data-close="overlayModal" type="button">×</button>
    </div>
    <div class="ov-body">
      <div class="ov-toolbar">
        <label>起 <input id="ovDateFrom" type="date" /></label>
        <label>止 <input id="ovDateTo" type="date" /></label>
        <div id="ovQuickRange" class="ov-quick">
          <button data-days="0" type="button">全部</button>
          <button data-days="30" type="button">近 30 天</button>
          <button data-days="90" type="button">近 90 天</button>
          <button data-days="365" type="button">近一年</button>
        </div>
        <button id="ovSelectAll" class="ov-act" type="button">勾选当前区间</button>
        <button id="ovClearAll" class="ov-act" type="button">清空勾选</button>
      </div>
      <div id="ovList" class="ov-list"></div>
    </div>
    <div id="ovProgress" class="ov-progress">
      <div class="ov-progress-text"><span id="ovProgressText">准备中...</span><span id="ovProgressPct">0%</span></div>
      <div class="ov-progress-bar"><div id="ovProgressFill" class="ov-progress-fill"></div></div>
    </div>
    <div class="ov-footer">
      <div class="ov-summary">已选 <b id="ovSelectedCount">0</b> / 200 条 · 约 <span id="ovPointEstimate">0</span> 点 <span id="ovHint" class="ov-warn"></span></div>
      <div class="ov-actions">
        <button id="ovCancelBtn" class="ov-act" type="button" style="display:none;">取消加载</button>
        <button id="ovSubmit" class="ov-primary" type="button" disabled>叠加渲染</button>
      </div>
    </div>
  </div>
</div>

<script>
(function() {
  "use strict";

  const STORAGE_KEY = "leapauto_tracker_secret_v1";
  const THEME_KEY = "leapauto_web_map_dark_v1";
  const LIVE_ACTIVE_POLL_MS = 5000;
  const LIVE_IDLE_POLL_MS = 30000;
  const LIVE_GLIDE_MS = 1200;

  let apiSecret = "";
  let cookieSessionActive = false;
  let rememberSessionPref = true;
  let statusData = null;
  let liveVehicleData = null;
  let liveVehicleFocusPin = null;
  let lastTopbarHeight = 0;
  let allTrips = [];
  let filteredTrips = [];
  let chargeData = null;
  let selectedTripId = null;
  let currentPoints = [];
  let filterDays = 0;
  let selectedYear = "all";
  let yearDropdownOpen = false;
  const expandedMonths = new Set();
  const transientCollapsedMonths = new Set();
  let monthsSeeded = false;
  let searchQuery = "";
  let livePollTimer = 0;
  let livePollInFlight = false;
  let livePollGeneration = 0;
  let liveGlideRafId = 0;

  // 地图与回放状态
  let mapDark = false;
  try { mapDark = localStorage.getItem(THEME_KEY) === "1"; } catch (_e) {}
  const SAT_KEY = "leapauto_web_map_sat_v1";
  let mapSatellite = false;
  try { mapSatellite = localStorage.getItem(SAT_KEY) === "1"; } catch (_e) {}
  let zoom = 13.5;
  let centerLat = 30.2741;
  let centerLon = 120.1551;
  let progress = 0; // 0 .. currentPoints.length - 1
  let playing = false;
  let speedRate = 30;
  let rafId = 0;
  let lastFrameMs = 0;
  let basePtsPerSec = 1.0;
  let currentTripIsLive = false;
  let followCar = false;
  let curAngle = 0;
  let angleInitialized = false;

  const tileCache = new Map();
  const trackCache = new Map();
  const BASE_X = [], BASE_Y = [], SEG_COLORS = [];

  // 多次轨迹叠加状态（只读魔搭本地 track_points，单次上限 200 条 / 30000 点）
  const OVERLAY_MAX_TRIPS = 200;
  const OVERLAY_MAX_POINTS = 30000;
  const OVERLAY_BATCH_TRIPS = 20;
  let overlayActive = false;
  let overlayTripsData = null;
  let overlaySelected = new Set();
  let overlayCancel = false;
  let overlayRequestGen = 0;
  let overlayLoading = false;
  const overlayPointCache = new Map();
  const SEG_C1X = [], SEG_C1Y = [], SEG_C2X = [], SEG_C2Y = [];

  const $ = (id) => document.getElementById(id);
  const canvas = $("mapCanvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  let viewW = 1, viewH = 1, dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  function hasActiveAuth() {
    return Boolean((apiSecret && apiSecret.length >= 8) || cookieSessionActive);
  }
  function readSavedSecret() {
    try { return localStorage.getItem(STORAGE_KEY) || sessionStorage.getItem(STORAGE_KEY) || ""; }
    catch (_e) { return ""; }
  }
  function readRememberPref() {
    try {
      if (localStorage.getItem(STORAGE_KEY)) return true;
      if (sessionStorage.getItem(STORAGE_KEY)) return false;
    } catch (_e) {}
    return true;
  }
  function saveSecret(sec, remember) {
    rememberSessionPref = !!remember;
    try {
      if (remember) { localStorage.setItem(STORAGE_KEY, sec); sessionStorage.removeItem(STORAGE_KEY); }
      else { localStorage.removeItem(STORAGE_KEY); sessionStorage.setItem(STORAGE_KEY, sec); }
    } catch (_e) {}
  }
  function clearSavedSecret() {
    try { localStorage.removeItem(STORAGE_KEY); sessionStorage.removeItem(STORAGE_KEY); } catch (_e) {}
  }

  async function apiFetch(path, opts) {
    const options = Object.assign({ credentials: "same-origin" }, opts || {});
    const baseHeaders = {
      "X-Tracker-Requested-With": "LeapAutoWeb",
      "X-Tracker-Remember": rememberSessionPref ? "1" : "0"
    };
    if (apiSecret) {
      baseHeaders["X-Tracker-Secret"] = apiSecret;
    }
    const headers = Object.assign(baseHeaders, options.headers || {});
    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.json);
      delete options.json;
    }
    options.headers = headers;
    const resp = await fetch(path, options);
    if (resp.status === 401 || resp.status === 403 || resp.status === 429) {
      let detail = "管理密码不正确或请求受限";
      try { const j = await resp.json(); detail = j.detail || j.Message || detail; } catch (_e) {}
      const err = new Error(detail);
      err.authError = true;
      err.invalidSecret = (resp.status === 401 || resp.status === 403);
      err.rateLimited = (resp.status === 429);
      err.status = resp.status;
      throw err;
    }
    if (!resp.ok) {
      let msg = "请求失败 (HTTP " + resp.status + ")";
      try { const j = await resp.json(); msg = j.detail || msg; } catch (_e) {}
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return resp.json();
  }

  function escHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function pad2(n) { return n < 10 ? "0" + n : "" + n; }
  const WEEK_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  function fmtHHMM(ms) {
    if (!ms) return "--:--";
    const d = new Date(ms);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function fmtDateKey(ms) {
    const d = new Date(ms);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function fmtMonthKey(ms) {
    const d = new Date(ms);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1);
  }
  function fmtDayTitle(ms) {
    const d = new Date(ms);
    return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + WEEK_NAMES[d.getDay()];
  }
  function fmtDateTimeFull(ms, refYear) {
    if (!ms) return "--";
    const d = new Date(ms);
    const curY = refYear != null ? refYear : new Date().getFullYear();
    const yPrefix = d.getFullYear() !== curY ? (d.getFullYear() + "年") : "";
    return yPrefix + (d.getMonth() + 1) + "月" + pad2(d.getDate()) + "日 " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function fmtParkedPeriodHtml(startMs, endMs, refYear) {
    if (!startMs) return "--";
    const curY = refYear != null ? refYear : new Date().getFullYear();
    const s = new Date(startMs);
    const sY = s.getFullYear();
    const e = (endMs && endMs > startMs) ? new Date(endMs) : null;
    const eY = e ? e.getFullYear() : sY;
    const needSY = (sY !== curY) || (sY !== eY);
    const sDate = (needSY ? (sY + "年") : "") + (s.getMonth() + 1) + "月" + pad2(s.getDate()) + "日";
    const sTime = pad2(s.getHours()) + ":" + pad2(s.getMinutes());
    if (!e) {
      return escHtml(sDate + " " + sTime);
    }
    const needEY = (eY !== curY) || (sY !== eY);
    const eDate = (needEY ? (eY + "年") : "") + (e.getMonth() + 1) + "月" + pad2(e.getDate()) + "日";
    const eTime = pad2(e.getHours()) + ":" + pad2(e.getMinutes());
    if (sY === eY && s.getMonth() === e.getMonth() && s.getDate() === e.getDate()) {
      return '<span style="white-space:nowrap;">' + escHtml(sDate) + '</span> ' +
        '<span style="white-space:nowrap;">' + escHtml(sTime + " → " + eTime) + '</span>';
    }
    return '<div style="white-space:nowrap;">' + escHtml(sDate + " " + sTime) + '</div>' +
      '<div style="white-space:nowrap;color:var(--text-sub);font-size:11.5px;">→ ' + escHtml(eDate + " " + eTime) + '</div>';
  }
  function summarizeTripYears(trips) {
    const byYear = new Map();
    let totalCount = 0;
    let totalKm = 0;
    for (const t of (trips || [])) {
      if (!t || !t.start_time_ms) continue;
      const yr = new Date(t.start_time_ms).getFullYear();
      if (!isFinite(yr)) continue;
      const dist = Number(t.distance_km) || 0;
      totalCount++;
      totalKm += dist;
      let entry = byYear.get(yr);
      if (!entry) {
        entry = { year: yr, count: 0, km: 0 };
        byYear.set(yr, entry);
      }
      entry.count++;
      entry.km += dist;
    }
    const years = Array.from(byYear.values()).sort((a, b) => b.year - a.year);
    return { totalCount, totalKm, years, isMultiYear: years.length >= 2 };
  }
  function groupTripsByMonthAndDay(trips, nowMs, selectedYr) {
    const refMs = nowMs || Date.now();
    const curYear = new Date(refMs).getFullYear();
    const todayKey = fmtDateKey(refMs);
    const months = [];
    const byMonth = new Map();
    const explicitSingleYear = Boolean(selectedYr && selectedYr !== "all");

    for (const t of (trips || [])) {
      if (!t || !t.start_time_ms) continue;
      const d = new Date(t.start_time_ms);
      const yr = d.getFullYear();
      const mo = d.getMonth() + 1;
      const ym = yr + "-" + pad2(mo);
      let mg = byMonth.get(ym);
      if (!mg) {
        const showYearPrefix = !explicitSingleYear && yr !== curYear;
        const title = (showYearPrefix ? (yr + "年") : "") + pad2(mo) + "月";
        mg = { ym, year: yr, month: mo, title, count: 0, km: 0, days: [], _byDay: new Map() };
        byMonth.set(ym, mg);
        months.push(mg);
      }
      const dist = Number(t.distance_km) || 0;
      mg.count++;
      mg.km += dist;

      const dk = fmtDateKey(t.start_time_ms);
      let dg = mg._byDay.get(dk);
      if (!dg) {
        const isToday = dk === todayKey;
        const baseDayTitle = fmtDayTitle(t.start_time_ms);
        dg = {
          key: dk,
          isToday,
          title: isToday ? ("今天 · " + baseDayTitle) : baseDayTitle,
          trips: [],
          km: 0
        };
        mg._byDay.set(dk, dg);
        mg.days.push(dg);
      }
      dg.trips.push(t);
      dg.km += dist;
    }
    for (const mg of months) { delete mg._byDay; }
    return months;
  }
  function fmtMMSS(sec) {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return pad2(m) + ":" + pad2(r);
  }
  function fmtSoc(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    if (!isFinite(n)) return null;
    const clamped = Math.max(0, Math.min(100, n));
    const r1 = Math.round((clamped + Number.EPSILON) * 10) / 10;
    return Math.abs(r1).toFixed(1);
  }
  function fmtTripSocSpan(startSoc, endSoc) {
    const s = fmtSoc(startSoc);
    const e = fmtSoc(endSoc);
    return (s !== null && e !== null) ? (s + "→" + e + "%") : "";
  }
  function fmtSocUsedFallback(startSoc, endSoc) {
    const s = fmtSoc(startSoc);
    const e = fmtSoc(endSoc);
    if (s === null || e === null) return "--";
    const diff1 = Math.round((Number(s) - Number(e)) * 10) / 10;
    return diff1 >= 0 ? (Math.abs(diff1).toFixed(1) + "%") : ("+" + Math.abs(diff1).toFixed(1) + "%(回收)");
  }
  function fmtChargeSocSpan(startSoc, endSoc) {
    const s = fmtSoc(startSoc);
    const e = fmtSoc(endSoc);
    return (s !== null && e !== null) ? (s + "% → " + e + "%") : "--";
  }
  function tripEffectiveEndMs(t, nowEpochMs) {
    if (!t) return 0;
    const baseEnd = Number(t.end_time_ms) || Number(t.start_time_ms) || 0;
    if (t.status === "active") {
      const nowVal = nowEpochMs != null ? Number(nowEpochMs) : Date.now();
      if (isFinite(nowVal) && nowVal > baseEnd && (nowVal - baseEnd) <= 10 * 60 * 1000) {
        return nowVal;
      }
    }
    return baseEnd;
  }
  function tripDurationMin(t, nowEpochMs) {
    const endMs = tripEffectiveEndMs(t, nowEpochMs);
    const ms = Math.max(0, endMs - (Number(t && t.start_time_ms) || 0));
    return Math.max(1, Math.round(ms / 60000));
  }
  function shouldGlideLiveUpdate(isActiveTrip, isPlaying, isGliding, currentProg, oldMaxIdx) {
    if (!isActiveTrip || isPlaying) return false;
    if (isGliding || oldMaxIdx <= 0) return true;
    return currentProg >= oldMaxIdx - 0.25;
  }
  function mergeUpdatedTripsList(existingTrips, incomingTopTrips) {
    const baseArr = Array.isArray(existingTrips) ? existingTrips : [];
    if (!Array.isArray(incomingTopTrips) || !incomingTopTrips.length) return baseArr.slice();
    const byId = new Map();
    for (const t of baseArr) {
      if (t && t.id != null) byId.set(t.id, t);
    }
    for (const inc of incomingTopTrips) {
      if (!inc || inc.id == null) continue;
      const prev = byId.get(inc.id);
      if (prev) {
        byId.set(inc.id, Object.assign({}, prev, inc, {
          start_location: inc.start_location || prev.start_location,
          end_location: inc.end_location || prev.end_location
        }));
      } else {
        byId.set(inc.id, inc);
      }
    }
    return Array.from(byId.values()).sort((a, b) => (Number(b.start_time_ms) || 0) - (Number(a.start_time_ms) || 0));
  }
  function isValidTrackCoord(p) {
    if (!p || p.lat == null || p.lon == null || p.lat === "" || p.lon === "") return false;
    const lat = Number(p.lat);
    const lon = Number(p.lon);
    if (!isFinite(lat) || !isFinite(lon)) return false;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return false;
    if (lat === 0 && lon === 0) return false;
    return true;
  }
  function filterStrictlyNewTrackPoints(existingPts, fetchedPts) {
    if (!Array.isArray(fetchedPts) || !fetchedPts.length) return [];
    const validFetched = fetchedPts.filter(isValidTrackCoord);
    if (!Array.isArray(existingPts) || !existingPts.length) return validFetched;
    const lastTs = Number(existingPts[existingPts.length - 1].ts_ms) || 0;
    return validFetched.filter(p => (Number(p.ts_ms) || 0) > lastTs);
  }
  function resolveLivePollIntervalMs(trips) {
    const hasActive = Array.isArray(trips) && trips.some(t => t && t.status === "active");
    return hasActive ? LIVE_ACTIVE_POLL_MS : LIVE_IDLE_POLL_MS;
  }
  function inferNearbyTripPoi(latVal, lonVal, knownTrips) {
    if (!isValidTrackCoord({ lat: latVal, lon: lonVal })) return "";
    const lat = Number(latVal), lon = Number(lonVal);
    const pool = Array.isArray(knownTrips) ? knownTrips : allTrips;
    let bestKm = Infinity;
    let bestName = "";
    for (const item of pool) {
      if (!item) continue;
      const eLoc = (item.end_location || "").trim();
      if (eLoc && isValidTrackCoord({ lat: item.end_lat, lon: item.end_lon })) {
        const d = geoDistanceKm(lat, lon, Number(item.end_lat), Number(item.end_lon));
        if (d < bestKm) { bestKm = d; bestName = eLoc; }
      }
      const sLoc = (item.start_location || "").trim();
      if (sLoc && isValidTrackCoord({ lat: item.start_lat, lon: item.start_lon })) {
        const d = geoDistanceKm(lat, lon, Number(item.start_lat), Number(item.start_lon));
        if (d < bestKm) { bestKm = d; bestName = sLoc; }
      }
    }
    if (!bestName) return "";
    if (bestKm <= 0.15) return bestName;
    if (bestKm <= 1.20) return bestName + "附近";
    return "";
  }
  function tripDisplayNames(t, knownTrips) {
    const pool = Array.isArray(knownTrips) ? knownTrips : allTrips;
    const rawS = (t && t.start_location ? String(t.start_location) : "").trim();
    const rawE = (t && t.end_location ? String(t.end_location) : "").trim();
    const hasStartCoord = t && isValidTrackCoord({ lat: t.start_lat, lon: t.start_lon });
    const hasEndCoord = t && isValidTrackCoord({ lat: t.end_lat, lon: t.end_lon });

    const s = rawS
      || (hasStartCoord ? inferNearbyTripPoi(t.start_lat, t.start_lon, pool) : "")
      || (hasStartCoord ? (Number(t.start_lat).toFixed(3) + "," + Number(t.start_lon).toFixed(3)) : "起点");

    let e = rawE;
    if (!e) {
      if (t && t.status === "active") {
        const liveInferred = hasEndCoord ? inferNearbyTripPoi(t.end_lat, t.end_lon, pool) : "";
        e = (liveInferred && liveInferred !== s && liveInferred !== (s + "附近")) ? liveInferred : "行驶中";
      } else {
        e = (hasEndCoord ? inferNearbyTripPoi(t.end_lat, t.end_lon, pool) : "")
          || (hasEndCoord ? (Number(t.end_lat).toFixed(3) + "," + Number(t.end_lon).toFixed(3)) : "终点");
      }
    }
    return { s, e };
  }

  // ==================== 解锁与数据加载 ====================
  function enterWorkspaceImmediate() {
    $("lockErr").textContent = "";
    $("lockOverlay").style.display = "none";
    $("appShell").classList.add("unlocked");
    updateMapSatBtn();
    resizeCanvas();
  }

  function lockWorkspace(clearServerCookie) {
    livePollGeneration++;
    clearLivePollTimer();
    cancelLiveGlide();
    stopPlayback();
    clearSavedSecret();
    apiSecret = "";
    cookieSessionActive = false;
    if (clearServerCookie) {
      fetch("./api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Tracker-Requested-With": "LeapAutoWeb" }
      }).catch(() => null);
    }
    statusData = null;
    liveVehicleData = null;
    liveVehicleFocusPin = null;
    chargeData = null;
    allTrips = [];
    currentPoints = [];
    selectedYear = "all";
    yearDropdownOpen = false;
    expandedMonths.clear();
    transientCollapsedMonths.clear();
    monthsSeeded = false;
    trackCache.clear();
    renderStorageTelemetry(null);
    if ($("liveVehicleStats")) $("liveVehicleStats").style.display = "none";
    $("secretField").value = "";
    $("appShell").removeAttribute("data-preauthed");
    $("appShell").classList.remove("unlocked");
    $("lockOverlay").style.display = "flex";
  }

  async function tryUnlock(secret, remember) {
    apiSecret = secret.trim();
    rememberSessionPref = !!remember;
    if (apiSecret.length < 8) {
      $("lockErr").textContent = "管理密码长度至少 8 位";
      return;
    }
    $("unlockBtn").disabled = true;
    $("lockErr").textContent = "";
    try {
      const loginRes = await apiFetch("./api/auth/login", {
        method: "POST",
        json: { remember: !!remember }
      });
      cookieSessionActive = true;
      statusData = (loginRes && loginRes.status) ? loginRes.status : await apiFetch("./api/status");
      saveSecret(apiSecret, remember);
      enterWorkspaceImmediate();
      await reloadAllData(true);
    } catch (err) {
      $("lockErr").textContent = err.message || "解锁失败，请检查密码";
      if (err && err.invalidSecret) clearSavedSecret();
    } finally {
      $("unlockBtn").disabled = false;
    }
  }

  $("unlockForm").addEventListener("submit", function(ev) {
    ev.preventDefault();
    tryUnlock($("secretField").value, $("rememberChk").checked);
  });

  function cancelLiveGlide() {
    if (liveGlideRafId) {
      cancelAnimationFrame(liveGlideRafId);
      liveGlideRafId = 0;
    }
  }

  function clearLivePollTimer() {
    if (livePollTimer) {
      clearTimeout(livePollTimer);
      livePollTimer = 0;
    }
  }

  $("btnLock").addEventListener("click", function() {
    lockWorkspace(true);
  });

  async function fetchAllTripsPaginated(maxTotal) {
    const cap = maxTotal || 6000;
    const maxPages = Math.max(6, Math.ceil(cap / 500));
    const collected = [];
    const seen = new Set();
    let cursor = null;
    for (let page = 0; page < maxPages && collected.length < cap; page++) {
      let url = "./api/trips?limit=500";
      if (cursor && cursor > 0) url += "&before_start_ms=" + encodeURIComponent(cursor);
      const tr = await apiFetch(url);
      const arr = (tr && Array.isArray(tr.trips)) ? tr.trips : [];
      if (!arr.length) break;
      let minStart = Infinity;
      let added = 0;
      for (const item of arr) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          collected.push(item);
          added++;
        }
        if (item.start_time_ms > 0 && item.start_time_ms < minStart) {
          minStart = item.start_time_ms;
        }
      }
      if (arr.length < 500 || added === 0 || !isFinite(minStart) || (cursor && minStart >= cursor)) break;
      cursor = minStart;
    }
    return collected;
  }

  let ecBackfillInFlight = false;

  async function maybeBackfillMissingTripEc() {
    if (ecBackfillInFlight || !allTrips.length) return;
    const hasPending = allTrips.some(t =>
      t.status === "completed" &&
      t.driver_ec_kwh == null &&
      t.ac_ec_kwh == null &&
      t.other_ec_kwh == null &&
      Number(t.ec_checked_count || 0) < 3 &&
      Number(t.end_time_ms || 0) > Number(t.start_time_ms || 0)
    );
    if (!hasPending) return;
    ecBackfillInFlight = true;
    try {
      const res = await apiFetch("./api/trips/backfill-ec", { method: "POST", json: { limit: 20 } });
      if (res && Number(res.settled || 0) > 0) {
        allTrips = await fetchAllTripsPaginated(6000);
        applyFiltersAndRenderList();
        if (selectedTripId) {
          const cur = allTrips.find(t => t.id === selectedTripId);
          if (cur) renderDetailCard(cur);
        }
      }
    } catch (_e) {
    } finally {
      ecBackfillInFlight = false;
    }
  }

  async function reloadAllData(selectFirstIfNone) {
    livePollGeneration++;
    try {
      const [st, tripsList, ch] = await Promise.all([
        apiFetch("./api/status"),
        fetchAllTripsPaginated(6000),
        apiFetch("./api/charge-ledger?limit=500").catch(() => null)
      ]);
      statusData = st;
      cookieSessionActive = true;
      if (!allTrips.length && $("mapToast").textContent.indexOf("重连") >= 0) {
        $("mapToast").style.display = "none";
      }
      if (st && st.live_vehicle !== undefined) {
        liveVehicleData = st.live_vehicle;
      }
      allTrips = tripsList;
      chargeData = ch;
      renderTopBar();
      applyFiltersAndRenderList();
      if (allTrips.length > 0) {
        const stillExists = selectedTripId && allTrips.some(t => t.id === selectedTripId);
        if (!stillExists && selectFirstIfNone) {
          await selectTrip(filteredTrips.length ? filteredTrips[0].id : allTrips[0].id);
        } else if (stillExists) {
          const cur = allTrips.find(t => t.id === selectedTripId);
          if (cur) renderDetailCard(cur);
        }
        maybeBackfillMissingTripEc();
      } else {
        selectedTripId = null;
        currentPoints = [];
        $("detailCard").classList.add("hidden");
        $("playbackDock").classList.add("hidden");
        renderMap();
      }
      scheduleNextLivePoll();
    } catch (err) {
      if (err && err.invalidSecret) {
        lockWorkspace(true);
      } else {
        if (!allTrips.length) {
          $("mapToast").textContent = "云端节点连接同步中，稍后自动恢复...";
          $("mapToast").style.display = "block";
        }
        scheduleNextLivePoll(3000);
      }
    }
  }

  function scheduleNextLivePoll(customDelayMs) {
    clearLivePollTimer();
    if (!hasActiveAuth() || !$("appShell").classList.contains("unlocked") || document.hidden) return;
    const waitMs = customDelayMs != null ? Math.max(500, Number(customDelayMs)) : resolveLivePollIntervalMs(allTrips);
    livePollTimer = window.setTimeout(pollLiveActiveTripTick, waitMs);
  }

  async function pollLiveActiveTripTick() {
    clearLivePollTimer();
    if (!hasActiveAuth() || !$("appShell").classList.contains("unlocked") || document.hidden) return;
    if (livePollInFlight) {
      scheduleNextLivePoll();
      return;
    }
    livePollInFlight = true;
    const gen = livePollGeneration;
    const prevActive = allTrips.find(t => t && t.status === "active") || null;

    try {
      // 若此前因容器滚动重启首轮尚未加载全量数据，后台轮询恢复时自动补齐完整看板
      if (!statusData) {
        livePollInFlight = false;
        await reloadAllData(true);
        return;
      }
      const tr = await apiFetch("./api/trips?limit=5");
      if (gen !== livePollGeneration || !hasActiveAuth()) return;
      if (tr && tr.live_vehicle !== undefined) {
        liveVehicleData = tr.live_vehicle;
        if (statusData) statusData.live_vehicle = tr.live_vehicle;
      }
      const topTrips = (tr && Array.isArray(tr.trips)) ? tr.trips : [];
      if (topTrips.length > 0) {
        allTrips = mergeUpdatedTripsList(allTrips, topTrips);
      }
      const nowActive = allTrips.find(t => t && t.status === "active") || null;

      // 场景 1：网页开着期间车辆刚挂 D 挡新发车 -> 刷新列表并自动聚焦实时跟车
      if (!prevActive && nowActive) {
        if (nowActive.start_time_ms) {
          expandedMonths.add(fmtMonthKey(nowActive.start_time_ms));
        }
        renderTopBar();
        applyFiltersAndRenderList();
        if (!playing) {
          await selectTrip(nowActive.id);
        }
        return;
      }

      // 场景 2：正在存在活跃行程 -> 每 5 秒刷新侧边栏里程/时长/精准电量，若当前选中该行程则增量追点并 1.2s 平滑滑行
      if (nowActive) {
        renderTopBar();
        applyFiltersAndRenderList();
        if (selectedTripId === nowActive.id) {
          currentTripIsLive = true;
          renderDetailCard(nowActive);
          const lastKnownTs = currentPoints.length ? (Number(currentPoints[currentPoints.length - 1].ts_ms) || 0) : 0;
          let trackUrl = "./api/tracks?trip_id=" + encodeURIComponent(nowActive.id);
          if (lastKnownTs > 0) trackUrl += "&after_ts_ms=" + encodeURIComponent(lastKnownTs);
          const ptRes = await apiFetch(trackUrl);
          if (gen !== livePollGeneration || selectedTripId !== nowActive.id) return;
          const deltaPts = filterStrictlyNewTrackPoints(currentPoints, (ptRes && ptRes.points) || []);
          if (deltaPts.length > 0) {
            const oldMaxIdx = Math.max(0, currentPoints.length - 1);
            const shouldGlide = shouldGlideLiveUpdate(true, playing, liveGlideRafId !== 0, progress, oldMaxIdx);
            appendLiveTrackPoints(deltaPts, nowActive, shouldGlide);
          }
        }
        return;
      }

      // 场景 3：刚才进行中的行程刚挂 P 挡下电结单 -> 无感补齐终点、原位补画红色「终」圆标、缓存轨迹并触发三项能耗回填
      if (prevActive && !nowActive) {
        const settled = allTrips.find(t => t && t.id === prevActive.id) || null;
        const freshSt = await apiFetch("./api/status").catch(() => null);
        if (gen !== livePollGeneration || !hasActiveAuth()) return;
        if (freshSt) {
          statusData = freshSt;
          if (freshSt.live_vehicle !== undefined) liveVehicleData = freshSt.live_vehicle;
        }
        renderTopBar();
        applyFiltersAndRenderList();

        if (settled && selectedTripId === settled.id) {
          const lastKnownTs = currentPoints.length ? (Number(currentPoints[currentPoints.length - 1].ts_ms) || 0) : 0;
          let tailUrl = "./api/tracks?trip_id=" + encodeURIComponent(settled.id);
          if (lastKnownTs > 0) tailUrl += "&after_ts_ms=" + encodeURIComponent(lastKnownTs);
          const tailRes = await apiFetch(tailUrl).catch(() => null);
          if (gen !== livePollGeneration || selectedTripId !== settled.id) return;
          const tailDelta = filterStrictlyNewTrackPoints(currentPoints, (tailRes && tailRes.points) || []);
          if (tailDelta.length > 0) {
            const oldMaxIdx = Math.max(0, currentPoints.length - 1);
            const shouldGlide = shouldGlideLiveUpdate(true, playing, liveGlideRafId !== 0, progress, oldMaxIdx);
            appendLiveTrackPoints(tailDelta, settled, shouldGlide);
          }
          currentTripIsLive = false;
          if (currentPoints.length > 0) {
            trackCache.set(settled.id, currentPoints.slice());
          }
          renderDetailCard(settled);
          updatePlaybackHud();
          renderMap();
        }
        maybeBackfillMissingTripEc();
        return;
      }

      // 场景 4：驻车/充电静默巡检态（30s）-> 自动刷新顶栏实时位置、当前电量/充电功率、车内温度与门锁安防状态
      renderTopBar();
      if (liveVehicleFocusPin) {
        const info = formatLiveVehicleTelemetry(liveVehicleData, allTrips, Date.now());
        if (info && info.hasCoords) {
          liveVehicleFocusPin = { lat: info.targetLat, lon: info.targetLon, label: info.locText || "当前车辆位置" };
          renderMap();
        }
      }
    } catch (err) {
      if (err && err.invalidSecret) {
        lockWorkspace(true);
        return;
      }
    } finally {
      livePollInFlight = false;
      if (hasActiveAuth() && $("appShell").classList.contains("unlocked") && !document.hidden) {
        scheduleNextLivePoll();
      }
    }
  }

  document.addEventListener("visibilitychange", function() {
    if (document.hidden) {
      clearLivePollTimer();
    } else if (hasActiveAuth() && $("appShell").classList.contains("unlocked")) {
      pollLiveActiveTripTick();
    }
  });

  const ELASTIC_VOLUME_THRESHOLD_BYTES = 100 * 1024 * 1024 * 1024 * 1024; // 100 TB 共享弹性云存储识别阈值

  function fmtStorageBytes(bytes, compact) {
    if (bytes == null || typeof bytes === "boolean") return "--";
    const b = Number(bytes);
    if (!isFinite(b) || b < 0) return "--";
    if (b < 1024) return Math.round(b) + " B";
    const kb = b / 1024;
    if (kb < 1024) return kb.toFixed(1) + " KB";
    const mb = kb / 1024;
    if (mb < 1024) return (mb < 10 && !compact ? mb.toFixed(2) : mb.toFixed(1)) + " MB";
    const gb = mb / 1024;
    if (gb < 1024) return (compact ? gb.toFixed(1) : gb.toFixed(2)) + " GB";
    const tb = gb / 1024;
    return (compact ? tb.toFixed(1) : tb.toFixed(2)) + " TB";
  }

  function formatStorageTelemetry(storage) {
    if (!storage || typeof storage !== "object") return null;
    const dbBytes = (storage.db_size_bytes != null && isFinite(Number(storage.db_size_bytes)) && Number(storage.db_size_bytes) >= 0)
      ? Number(storage.db_size_bytes)
      : ((storage.db_size_mb != null && isFinite(Number(storage.db_size_mb)) && Number(storage.db_size_mb) >= 0)
        ? Math.round(Number(storage.db_size_mb) * 1024 * 1024)
        : -1);
    if (dbBytes < 0) return null;

    const totalBytes = (storage.disk_total_bytes != null && isFinite(Number(storage.disk_total_bytes)) && Number(storage.disk_total_bytes) > 0)
      ? Number(storage.disk_total_bytes)
      : ((storage.neon_free_quota_mb != null && isFinite(Number(storage.neon_free_quota_mb)) && Number(storage.neon_free_quota_mb) > 0)
        ? Math.round(Number(storage.neon_free_quota_mb) * 1024 * 1024)
        : -1);
    const freeBytes = (storage.disk_free_bytes != null && isFinite(Number(storage.disk_free_bytes)) && Number(storage.disk_free_bytes) >= 0)
      ? Number(storage.disk_free_bytes)
      : ((storage.neon_remaining_mb != null && isFinite(Number(storage.neon_remaining_mb)) && Number(storage.neon_remaining_mb) >= 0)
        ? Math.round(Number(storage.neon_remaining_mb) * 1024 * 1024)
        : -1);
    const usedBytes = (storage.disk_used_bytes != null && isFinite(Number(storage.disk_used_bytes)) && Number(storage.disk_used_bytes) >= 0)
      ? Number(storage.disk_used_bytes)
      : ((totalBytes > 0 && freeBytes >= 0) ? Math.max(0, totalBytes - freeBytes) : -1);

    const hasDisk = totalBytes > 0 && freeBytes >= 0 && usedBytes >= 0;
    const isElastic = hasDisk && totalBytes >= ELASTIC_VOLUME_THRESHOLD_BYTES;
    const usagePct = (hasDisk && !isElastic)
      ? Math.min(100, Math.max(0, (storage.disk_usage_pct != null && isFinite(Number(storage.disk_usage_pct)))
        ? Number(storage.disk_usage_pct)
        : ((usedBytes / totalBytes) * 100)))
      : 0;

    const isLowSpace = hasDisk && !isElastic && (
      usagePct >= 92.0 ||
      (totalBytes >= 2 * 1024 * 1024 * 1024 && freeBytes < 256 * 1024 * 1024) ||
      freeBytes < 48 * 1024 * 1024
    );

    const dbLabel = fmtStorageBytes(dbBytes, false);
    const dbCompact = fmtStorageBytes(dbBytes, true);
    const backendName = storage.backend === "postgresql"
      ? "PostgreSQL 云库"
      : (storage.volume_kind === "persistent_workspace" ? "SQLite 持久盘 (WAL)" : "SQLite 本地库 (WAL)");

    let topText = dbCompact;
    let topTitle = "轨迹库占用 " + dbLabel + "（点击查看存储空间详情）";
    let pctHeader = "仅统计数据库体积";
    let usedVal = "--";
    let totalHint = "未上报磁盘配额";
    let freeVal = "--";
    let freeHint = "状态正常";
    let estYears = "--";
    let dbBarPct = 0;
    let otherBarPct = 0;

    if (isElastic) {
      topText = dbCompact + " / 弹性持久盘";
      topTitle = "轨迹库占用 " + dbLabel + " · 云端弹性共享持久盘空间充裕";
      pctHeader = "云端弹性持久卷 · 空间充裕";
      usedVal = dbLabel;
      totalHint = "弹性共享云存储";
      freeVal = "充裕";
      freeHint = "持久卷读写正常";
      estYears = "> 50 年";
      dbBarPct = 1.5;
      otherBarPct = 0;
    } else if (hasDisk) {
      const freeCompact = fmtStorageBytes(freeBytes, true);
      topText = dbCompact + " / 余 " + freeCompact;
      usedVal = fmtStorageBytes(usedBytes, false);
      totalHint = "总容量 " + fmtStorageBytes(totalBytes, true);
      freeVal = fmtStorageBytes(freeBytes, false);
      freeHint = isLowSpace ? "建议清理宿主机其他大文件" : "持久卷读写正常";
      pctHeader = (isLowSpace ? "⚠️ " : "") + "磁盘使用率 " + usagePct.toFixed(1) + "% · " + (isLowSpace ? "可用空间不足" : "空间充裕");
      topTitle = "轨迹库 " + dbLabel + " · 磁盘已用 " + usedVal + " / 可用 " + freeVal + " (" + totalHint + ")";

      const estPerYearBytes = 18 * 1024 * 1024;
      const yearsRaw = freeBytes / estPerYearBytes;
      estYears = yearsRaw >= 50 ? "> 50 年" : (yearsRaw >= 1 ? ("约 " + Math.floor(yearsRaw) + " 年") : "< 1 年");

      const rawDbPct = Math.min(100, Math.max(0, (dbBytes / totalBytes) * 100));
      dbBarPct = dbBytes > 0 ? Math.max(0.8, rawDbPct) : 0;
      otherBarPct = Math.max(0, Math.min(100 - dbBarPct, usagePct - rawDbPct));
    }

    const tripsCnt = Number(storage.trip_count) || 0;
    const ptsCnt = Number(storage.point_count) || 0;
    const dbHint = tripsCnt.toLocaleString() + " 趟 · " + ptsCnt.toLocaleString() + " 轨迹点";

    return {
      backendName,
      isLowSpace,
      hasDisk,
      isElastic,
      topText,
      topTitle,
      pctHeader,
      dbLabel,
      dbHint,
      usedVal,
      totalHint,
      freeVal,
      freeHint,
      estYears,
      dbBarPct,
      otherBarPct
    };
  }

  function renderStorageTelemetry(storage) {
    const info = formatStorageTelemetry(storage);
    const chip = $("statStorageWrap");
    const panel = $("admStoragePanel");
    if (!info) {
      if (chip) chip.style.display = "none";
      if (panel) panel.style.display = "none";
      return;
    }
    if (chip) {
      chip.style.display = "inline-flex";
      chip.classList.toggle("warn", info.isLowSpace);
      chip.title = info.topTitle;
      $("statStorage").textContent = info.topText;
    }
    if (panel) {
      panel.style.display = "flex";
      $("admSpBackend").textContent = info.backendName;
      const pctEl = $("admSpPct");
      pctEl.textContent = info.pctHeader;
      pctEl.classList.toggle("warn", info.isLowSpace);
      $("admSpBarWrap").style.display = (info.hasDisk || info.isElastic) ? "flex" : "none";
      $("admSpBarDb").style.width = info.dbBarPct.toFixed(2) + "%";
      const otherEl = $("admSpBarOther");
      otherEl.style.width = info.otherBarPct.toFixed(2) + "%";
      otherEl.classList.toggle("warn", info.isLowSpace);
      $("admSpDbVal").textContent = info.dbLabel;
      $("admSpDbHint").textContent = info.dbHint;
      $("admSpUsedVal").textContent = info.usedVal;
      $("admSpTotalHint").textContent = info.totalHint;
      const freeEl = $("admSpFreeVal");
      freeEl.textContent = info.freeVal;
      freeEl.className = "spm-val " + (info.isLowSpace ? "warn" : "good");
      $("admSpFreeHint").textContent = info.freeHint;
      $("admSpEstYears").textContent = info.estYears;
    }
  }

  function geoDistanceKm(lat1, lon1, lat2, lon2) {
    const r = 6371.0088;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const p1 = toRad(lat1), p2 = toRad(lat2);
    const dp = toRad(lat2 - lat1), dl = toRad(lon2 - lon1);
    const a = Math.sin(dp / 2) * Math.sin(dp / 2) +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function fmtSyncAgeShort(tsMs, nowEpochMs) {
    const ts = Number(tsMs) || 0;
    if (ts <= 0) return "";
    const nowVal = nowEpochMs != null ? Number(nowEpochMs) : Date.now();
    const diffSec = Math.max(0, Math.round((nowVal - ts) / 1000));
    if (diffSec < 45) return "刚刚";
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return diffMin + "分钟前";
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + "小时前";
    return Math.floor(diffHr / 24) + "天前";
  }

  function fmtCompactTemp(val) {
    if (val == null || typeof val === "boolean") return "";
    const n = Number(val);
    if (!isFinite(n)) return "";
    return (Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1)) + "°C";
  }

  function fmtOdometerKm(val) {
    if (val == null || typeof val === "boolean") return "";
    const n = Number(val);
    if (!isFinite(n) || n <= 0) return "";
    const hasFrac = Math.abs(n - Math.round(n)) >= 0.05;
    const raw = hasFrac ? n.toFixed(1) : String(Math.round(n));
    const parts = raw.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return parts.join(".") + " km";
  }

  function formatLiveVehicleTelemetry(liveVehicle, trips, nowEpochMs) {
    const lv = (liveVehicle && typeof liveVehicle === "object") ? liveVehicle : null;
    const tripArr = Array.isArray(trips) ? trips : [];
    const activeTrip = tripArr.find(t => t && t.status === "active") || null;
    const latestTrip = tripArr.length > 0 ? tripArr[0] : null;
    if (!lv && !latestTrip) return null;

    const nowVal = nowEpochMs != null ? Number(nowEpochMs) : Date.now();
    const syncTs = (lv && (Number(lv.received_at_ms) || Number(lv.ts_ms))) ||
      (latestTrip && (Number(latestTrip.end_time_ms) || Number(latestTrip.start_time_ms))) || 0;
    const syncAge = fmtSyncAgeShort(syncTs, nowVal);

    // 1. 实时坐标与历史常去中文地名就近匹配（180m 精准命中短地名，1.5km 命中“XX附近”）
    let targetLat = null, targetLon = null, fromLiveCoord = false;
    if (lv && lv.has_location && isValidTrackCoord(lv)) {
      targetLat = Number(lv.lat);
      targetLon = Number(lv.lon);
      fromLiveCoord = true;
    } else if (activeTrip) {
      const aCand = isValidTrackCoord({ lat: activeTrip.end_lat, lon: activeTrip.end_lon })
        ? { lat: activeTrip.end_lat, lon: activeTrip.end_lon }
        : { lat: activeTrip.start_lat, lon: activeTrip.start_lon };
      if (isValidTrackCoord(aCand)) {
        targetLat = Number(aCand.lat);
        targetLon = Number(aCand.lon);
      }
    } else if (latestTrip && isValidTrackCoord({ lat: latestTrip.end_lat, lon: latestTrip.end_lon })) {
      targetLat = Number(latestTrip.end_lat);
      targetLon = Number(latestTrip.end_lon);
    }
    const hasCoords = targetLat != null && targetLon != null;

    let matchedPoi = (lv && lv.location_name && String(lv.location_name).trim()) ? String(lv.location_name).trim() : "";
    if (!matchedPoi && hasCoords) {
      let bestKm = Infinity;
      let bestName = "";
      for (const t of tripArr) {
        if (!t) continue;
        const eLoc = (t.end_location || "").trim();
        if (eLoc && isValidTrackCoord({ lat: t.end_lat, lon: t.end_lon })) {
          const d = geoDistanceKm(targetLat, targetLon, Number(t.end_lat), Number(t.end_lon));
          if (d < bestKm) { bestKm = d; bestName = eLoc; }
        }
        const sLoc = (t.start_location || "").trim();
        if (sLoc && isValidTrackCoord({ lat: t.start_lat, lon: t.start_lon })) {
          const d = geoDistanceKm(targetLat, targetLon, Number(t.start_lat), Number(t.start_lon));
          if (d < bestKm) { bestKm = d; bestName = sLoc; }
        }
      }
      if (bestName && bestKm <= 0.18) {
        matchedPoi = bestName;
      } else if (bestName && bestKm <= 1.50) {
        matchedPoi = bestName + "附近";
      }
    }
    if (!matchedPoi && !fromLiveCoord && latestTrip) {
      matchedPoi = (latestTrip.end_location || latestTrip.start_location || "").trim();
    }

    const isDriving = Boolean((lv && lv.is_driving) || activeTrip);
    const spdVal = (lv && lv.speed_kmh != null && isFinite(Number(lv.speed_kmh))) ? Math.max(0, Math.round(Number(lv.speed_kmh))) : null;
    let locText = "";
    if (isDriving) {
      const spdPart = (spdVal != null && spdVal > 0) ? (spdVal + " km/h") : "行驶中";
      locText = matchedPoi ? (matchedPoi + " · " + spdPart) : ("行驶中" + (spdVal != null && spdVal > 0 ? (" · " + spdVal + " km/h") : ""));
    } else {
      locText = matchedPoi || (hasCoords ? "已驻车 · 点击定位" : "");
    }
    const locTitleParts = [];
    if (hasCoords) locTitleParts.push("点击在地图定位车辆当前位置");
    if (matchedPoi) locTitleParts.push("位置: " + matchedPoi);
    if (!fromLiveCoord && hasCoords) locTitleParts.push("来源: 最近行程终点");
    if (syncAge) locTitleParts.push("同步: " + syncAge);

    // 2. 当前电量 + 剩余续航 / 充电中实时功率与剩余时间
    const socNum = (lv && lv.soc != null && isFinite(Number(lv.soc)) && Number(lv.soc) >= 0 && Number(lv.soc) <= 100)
      ? Number(lv.soc)
      : ((latestTrip && latestTrip.end_soc != null && isFinite(Number(latestTrip.end_soc)) && Number(latestTrip.end_soc) >= 0)
        ? Number(latestTrip.end_soc)
        : null);
    const socStr = socNum != null ? (fmtSoc(socNum) + "%") : "";
    const chargeState = (lv && lv.charge_state != null && isFinite(Number(lv.charge_state))) ? Number(lv.charge_state) : null;
    const elecKm = (lv && lv.remaining_range_km != null && Number(lv.remaining_range_km) > 0) ? Math.round(Number(lv.remaining_range_km)) : null;
    const fuelSoc = (lv && lv.fuel_soc != null && isFinite(Number(lv.fuel_soc)) && Number(lv.fuel_soc) >= 0) ? Number(lv.fuel_soc) : null;
    const fuelKm = (lv && lv.fuel_range_km != null && Number(lv.fuel_range_km) > 0) ? Math.round(Number(lv.fuel_range_km)) : null;
    const combKm = (lv && lv.combined_range_km != null && Number(lv.combined_range_km) > 0) ? Math.round(Number(lv.combined_range_km)) : null;

    let socLabel = "电量";
    let socText = "";
    let socTone = "normal";
    if (chargeState === 1 && !isDriving) {
      socLabel = "⚡ 充电中";
      socTone = "charging";
      const pwrNum = (lv && lv.charging_power_kw != null && Number(lv.charging_power_kw) >= 0.3) ? Number(lv.charging_power_kw) : null;
      const remMin = (lv && lv.charge_remain_min != null && Number(lv.charge_remain_min) > 0) ? Math.round(Number(lv.charge_remain_min)) : 0;
      const remStr = remMin > 0
        ? (remMin < 60 ? ("余" + remMin + "分") : ("余" + Math.floor(remMin / 60) + "h" + (remMin % 60 ? (remMin % 60) + "m" : "")))
        : "";
      const extras = [];
      if (pwrNum != null) extras.push(pwrNum.toFixed(1) + " kW");
      if (remStr) extras.push(remStr);
      socText = (socStr || "--%") + (extras.length ? (" · " + extras.join(" ")) : "");
    } else if (chargeState === 2 && !isDriving && socNum != null && socNum >= 99.5) {
      socLabel = "⚡ 已充满";
      socTone = "charging";
      socText = socStr + (elecKm != null ? (" · " + elecKm + " km") : "");
    } else if (chargeState === 3 && !isDriving) {
      socLabel = "⚠️ 充电故障";
      socTone = "alert";
      socText = socStr || "请检查";
    } else if (chargeState === 4 && !isDriving) {
      socLabel = "预约充电";
      socText = (socStr || "--%") + (elecKm != null ? (" · " + elecKm + " km") : "");
    } else if (socStr) {
      if (socNum != null && socNum < 15) socTone = "warn";
      if (fuelSoc != null && (fuelKm != null || combKm != null)) {
        const ePart = elecKm != null ? (elecKm + " km") : (combKm != null ? ("综合 " + combKm + " km") : "");
        const fPart = fuelKm != null ? ("油 " + fuelKm + " km") : ("油 " + Math.round(fuelSoc) + "%");
        socText = socStr + (ePart ? (" · " + ePart) : "") + " · " + fPart;
      } else {
        socText = socStr + (elecKm != null ? (" · " + elecKm + " km") : "");
      }
    }

    const socTitleParts = [];
    if (socStr) socTitleParts.push("当前电量: " + socStr);
    if (elecKm != null) socTitleParts.push("纯电续航: " + elecKm + " km");
    if (fuelKm != null) socTitleParts.push("燃油续航: " + fuelKm + " km");
    if (combKm != null) socTitleParts.push("综合续航: " + combKm + " km");
    let odoVal = (lv && lv.mileage_km != null && Number(lv.mileage_km) > 0) ? Number(lv.mileage_km) : null;
    if (odoVal == null) {
      for (const t of tripArr) {
        if (!t) continue;
        const em = Number(t.end_mileage);
        const sm = Number(t.start_mileage);
        if (isFinite(em) && em > 0 && (odoVal == null || em > odoVal)) odoVal = em;
        if (isFinite(sm) && sm > 0 && (odoVal == null || sm > odoVal)) odoVal = sm;
      }
    }
    const odoText = odoVal != null ? fmtOdometerKm(odoVal) : "";
    const odoTitle = odoText ? ("整车仪表盘累计总里程: " + odoText) : "";
    if (odoText) socTitleParts.push("整车总里程: " + odoText);
    if (lv && lv.min_battery_temp_c != null && isFinite(Number(lv.min_battery_temp_c))) {
      socTitleParts.push("电池最低温: " + fmtCompactTemp(lv.min_battery_temp_c));
    }

    // 3. 车内温度 + 空调运行状态
    let tempText = "";
    let tempTone = "normal";
    const inTempStr = lv ? fmtCompactTemp(lv.interior_temp_c) : "";
    const acOn = Boolean(lv && lv.ac_on === true);
    const acSetStr = lv ? fmtCompactTemp(lv.ac_target_temp_c) : "";
    if (inTempStr) {
      if (acOn) {
        tempText = inTempStr + " · 空调" + (acSetStr ? (" " + acSetStr) : "开");
        tempTone = "active";
      } else {
        tempText = inTempStr;
      }
    } else if (acOn) {
      tempText = "空调" + (acSetStr ? (" " + acSetStr) : "已开启");
      tempTone = "active";
    }
    const tempTitleParts = [];
    if (inTempStr) tempTitleParts.push("车内实测温度: " + inTempStr);
    if (lv && lv.ac_on != null) tempTitleParts.push("空调状态: " + (acOn ? ("开启" + (acSetStr ? ("（设定 " + acSetStr + "）") : "")) : "关闭"));
    if (lv && lv.min_battery_temp_c != null) tempTitleParts.push("动力电池最低温: " + fmtCompactTemp(lv.min_battery_temp_c));

    // 4. 门锁 / 车窗 / 舱门 / 哨兵 / 四轮胎压安防胶囊
    let guardText = "";
    let guardTone = "normal";
    const openDoors = (lv && Array.isArray(lv.open_doors)) ? lv.open_doors.filter(Boolean) : [];
    const openWins = (lv && Array.isArray(lv.open_windows)) ? lv.open_windows.filter(Boolean) : [];
    const locked = lv ? lv.locked : null;
    const sentry = Boolean(lv && lv.sentry_mode === true);
    const tires = (lv && lv.tires_kpa && typeof lv.tires_kpa === "object") ? lv.tires_kpa : null;
    const tireNums = tires ? [tires.lf, tires.rf, tires.lr, tires.rr].filter(v => v != null && isFinite(Number(v))).map(Number) : [];
    const lowTire = tireNums.some(v => v < 200);
    const highTire = tireNums.some(v => v > 320);

    if (openDoors.length > 0) {
      guardText = "⚠️ " + (openDoors.length === 1 ? (openDoors[0] + "未关") : (openDoors[0] + "等" + openDoors.length + "处未关"));
      guardTone = "warn";
    } else if (!isDriving && locked === false) {
      guardText = openWins.length > 0 ? "⚠️ 未锁·窗未关" : "⚠️ 未落锁";
      guardTone = "warn";
    } else if (!isDriving && openWins.length > 0) {
      guardText = "⚠️ " + (openWins.length === 1 ? (openWins[0] + "窗未关") : ("车窗未关(" + openWins.length + ")"));
      guardTone = "warn";
    } else if (lowTire) {
      guardText = "⚠️ 胎压偏低";
      guardTone = "warn";
    } else if (highTire) {
      guardText = "⚠️ 胎压偏高";
      guardTone = "warn";
    } else if (!isDriving && locked === true) {
      guardText = sentry ? "已落锁 · 哨兵" : "已落锁";
      guardTone = "good";
    } else if (!isDriving && sentry) {
      guardText = "哨兵开启";
      guardTone = "good";
    }

    const guardTitleParts = [];
    if (locked != null) guardTitleParts.push("门锁: " + (locked ? "已落锁" : "未落锁"));
    if (openDoors.length) guardTitleParts.push("未关舱门: " + openDoors.join("、"));
    if (openWins.length) guardTitleParts.push("未关车窗: " + openWins.join("、"));
    if (lv && lv.sentry_mode != null) guardTitleParts.push("哨兵模式: " + (sentry ? "开启" : "关闭"));
    if (tires && tireNums.length > 0) {
      const fp = (v) => (v != null && isFinite(Number(v))) ? Math.round(Number(v)) : "--";
      guardTitleParts.push("四轮胎压(kPa): 左前" + fp(tires.lf) + " / 右前" + fp(tires.rf) + " / 左后" + fp(tires.lr) + " / 右后" + fp(tires.rr));
    }
    if (odoText) guardTitleParts.push("整车总里程: " + odoText);
    if (syncAge) guardTitleParts.push("车况更新: " + syncAge);

    const hasAnyVisible = Boolean(locText || socText || tempText || odoText || guardText);
    if (!hasAnyVisible) return null;

    return {
      hasCoords,
      targetLat,
      targetLon,
      isDriving,
      activeTripId: activeTrip ? activeTrip.id : null,
      locText,
      locTitle: locTitleParts.join(" · "),
      socLabel,
      socText,
      socTone,
      socTitle: socTitleParts.join(" · "),
      tempText,
      tempTone,
      tempTitle: tempTitleParts.join(" · "),
      odoText,
      odoTitle,
      guardText,
      guardTone,
      guardTitle: guardTitleParts.join(" · ")
    };
  }

  function renderLiveVehicleTopBar() {
    const wrap = $("liveVehicleStats");
    if (!wrap) return;
    const src = liveVehicleData || (statusData && statusData.live_vehicle) || null;
    const info = formatLiveVehicleTelemetry(src, allTrips, Date.now());
    if (!info) {
      wrap.style.display = "none";
      return;
    }
    wrap.style.display = "inline-flex";

    const locChip = $("statLocChip");
    if (info.locText) {
      locChip.style.display = "inline-flex";
      locChip.classList.toggle("clickable", info.hasCoords);
      locChip.title = info.locTitle || "车辆当前位置";
      $("statLiveLoc").textContent = info.locText;
    } else {
      locChip.style.display = "none";
    }

    const socWrap = $("statLiveSocWrap");
    if (info.socText) {
      socWrap.style.display = "inline";
      socWrap.className = info.socTone !== "normal" ? ("stat-tone-" + info.socTone) : "";
      socWrap.title = info.socTitle || "";
      $("statLiveSocLbl").textContent = info.socLabel;
      $("statLiveSoc").textContent = info.socText;
    } else {
      socWrap.style.display = "none";
    }

    const tempWrap = $("statLiveTempWrap");
    if (info.tempText) {
      tempWrap.style.display = "inline";
      tempWrap.className = info.tempTone !== "normal" ? ("stat-tone-" + info.tempTone) : "";
      tempWrap.title = info.tempTitle || "";
      $("statLiveTemp").textContent = info.tempText;
    } else {
      tempWrap.style.display = "none";
    }

    const odoWrap = $("statLiveOdoWrap");
    if (odoWrap) {
      if (info.odoText) {
        odoWrap.style.display = "inline";
        odoWrap.title = info.odoTitle || "";
        $("statLiveOdo").textContent = info.odoText;
      } else {
        odoWrap.style.display = "none";
      }
    }

    const guardWrap = $("statLiveGuardWrap");
    if (info.guardText) {
      guardWrap.style.display = "inline-flex";
      guardWrap.className = "stat-guard-chip" + (info.guardTone === "warn" ? " warn" : (info.guardTone === "good" ? " good" : ""));
      guardWrap.title = info.guardTitle || "";
      $("statLiveGuard").textContent = info.guardText;
    } else {
      guardWrap.style.display = "none";
    }
  }

  function renderTopBar() {
    const poller = (statusData && statusData.poller) || {};
    const sess = (statusData && statusData.session) || {};
    const paused = !!poller.paused;
    $("pollerDot").className = "status-dot" + (paused ? " paused" : "");
    const car = sess.car_type ? (" · " + sess.car_type) : "";
    const ver = (statusData && statusData.server_version) ? (" · v" + statusData.server_version) : "";
    const role = !sess.logged_in ? "待同步凭据" : (paused ? "已暂停" : "采集中");
    $("roleBadge").textContent = role + car + ver;

    renderLiveVehicleTopBar();

    const now = new Date();
    const curYm = now.getFullYear() + "-" + pad2(now.getMonth() + 1);
    let totalKm = 0, monthKm = 0;
    for (const t of allTrips) {
      const d = Number(t.distance_km) || 0;
      totalKm += d;
      if (fmtDateKey(t.start_time_ms).startsWith(curYm)) monthKm += d;
    }
    $("statTrips").textContent = allTrips.length + " 次 / " + totalKm.toFixed(1) + " km";
    $("statMonthKm").textContent = monthKm.toFixed(1) + " km";

    const cycles = (chargeData && Array.isArray(chargeData.cycles)) ? chargeData.cycles : [];
    if (cycles.length > 0) {
      const sumKwh = cycles.reduce((acc, c) => acc + (Number(c.energy_kwh) || 0), 0);
      $("statCharge").textContent = cycles.length + " 次 / " + sumKwh.toFixed(0) + " kWh";
    } else {
      $("statCharge").textContent = "-";
    }
    renderStorageTelemetry(statusData && statusData.storage);

    const tb = document.querySelector(".topbar");
    if (tb && tb.offsetHeight > 0 && tb.offsetHeight !== lastTopbarHeight) {
      lastTopbarHeight = tb.offsetHeight;
      if (typeof resizeCanvas === "function" && canvas && canvas.parentElement) {
        window.requestAnimationFrame(resizeCanvas);
      }
    }
  }

  // ==================== 侧边栏过滤与行程列表渲染（方式 A-1：跨年下拉账单 + 月度可折叠分组） ====================
  function closeYearDropdown() {
    yearDropdownOpen = false;
    const dd = $("yearDropdown");
    if (dd) dd.classList.remove("open");
  }

  function renderYearFilterControls(yearSummary, curYear) {
    const tabsWrap = $("rangeTabs");
    const allBtn = $("btnAllYears");
    const dd = $("yearDropdown");
    if (!tabsWrap || !allBtn || !dd) return;

    if (selectedYear !== "all" && !yearSummary.years.some(y => String(y.year) === String(selectedYear))) {
      selectedYear = "all";
    }

    if (!yearSummary.isMultiYear) {
      tabsWrap.classList.remove("has-years");
      allBtn.textContent = "全部";
      closeYearDropdown();
      dd.innerHTML = "";
    } else {
      tabsWrap.classList.add("has-years");
      const btnLabel = selectedYear === "all" ? "全部年份" : (selectedYear + "年");
      allBtn.innerHTML = '<span>' + escHtml(btnLabel) + '</span><span class="mini-arrow">▾</span>';

      let itemsHtml =
        '<div class="yd-item' + (selectedYear === "all" ? ' selected' : '') + '" data-pick-year="all">' +
          '<div class="yd-left"><span class="yd-dot"></span><span>全部年份</span></div>' +
          '<div class="yd-right">' + yearSummary.totalCount.toLocaleString() + ' 趟 · ' + Math.round(yearSummary.totalKm).toLocaleString() + ' km</div>' +
        '</div>';
      for (const y of yearSummary.years) {
        const isSel = String(y.year) === String(selectedYear);
        const ySuffix = y.year === curYear ? " (今年)" : "";
        itemsHtml +=
          '<div class="yd-item' + (isSel ? ' selected' : '') + '" data-pick-year="' + y.year + '">' +
            '<div class="yd-left"><span class="yd-dot"></span><span>' + y.year + ' 年' + ySuffix + '</span></div>' +
            '<div class="yd-right">' + y.count.toLocaleString() + ' 趟 · ' + Math.round(y.km).toLocaleString() + ' km</div>' +
          '</div>';
      }
      const prevYdScroll = dd.querySelector(".yd-scroll") ? dd.querySelector(".yd-scroll").scrollTop : 0;
      dd.innerHTML =
        '<div class="yd-title"><span>按年份筛选（共 ' + yearSummary.years.length + ' 年）</span><span>趟数 · 年度里程</span></div>' +
        '<div class="yd-scroll">' + itemsHtml + '</div>';
      const nextYdScrollEl = dd.querySelector(".yd-scroll");
      if (nextYdScrollEl && prevYdScroll > 0) nextYdScrollEl.scrollTop = prevYdScroll;
      dd.classList.toggle("open", yearDropdownOpen);
    }

    document.querySelectorAll("#rangeTabs .filter-tab").forEach(b => {
      const bDays = Number(b.getAttribute("data-days")) || 0;
      b.classList.toggle("active", bDays === filterDays);
    });
  }

  function applyFiltersAndRenderList() {
    const nowMs = Date.now();
    const curYear = new Date(nowMs).getFullYear();
    const todayKey = fmtDateKey(nowMs);
    const q = searchQuery.trim().toLowerCase();

    const yearSummary = summarizeTripYears(allTrips);
    renderYearFilterControls(yearSummary, curYear);

    filteredTrips = allTrips.filter(t => {
      if (filterDays === 1) {
        if (fmtDateKey(t.start_time_ms) !== todayKey) return false;
      } else if (filterDays > 1) {
        if (nowMs - t.start_time_ms > filterDays * 86400000) return false;
      } else if (selectedYear !== "all") {
        if (String(new Date(t.start_time_ms).getFullYear()) !== String(selectedYear)) return false;
      }
      if (q) {
        const names = tripDisplayNames(t);
        const dt = new Date(t.start_time_ms);
        const yNum = dt.getFullYear();
        const mNum = dt.getMonth() + 1;
        const dNum = dt.getDate();
        const dayStr =
          fmtDayTitle(t.start_time_ms) + " " +
          fmtDateKey(t.start_time_ms) + " " +
          yNum + "年" + mNum + "月" + dNum + "日 " +
          yNum + "年" + pad2(mNum) + "月";
        const hay = (names.s + " " + names.e + " " + dayStr + " " + (t.distance_km || "")).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const container = $("tripList");
    if (!filteredTrips.length) {
      container.innerHTML = '<div class="empty-hint">暂无匹配的行程记录<br/>开车出行挂 D 挡后将自动采集并归档</div>';
      return;
    }

    const effectiveYrMode = filterDays === 0 ? selectedYear : "all";
    const monthGroups = groupTripsByMonthAndDay(filteredTrips, nowMs, effectiveYrMode);
    if (!monthsSeeded && monthGroups.length > 0) {
      expandedMonths.add(monthGroups[0].ym);
      monthsSeeded = true;
    }
    const autoExpandMode = q.length > 0 || filterDays > 0;

    const htmlParts = [];
    for (const mg of monthGroups) {
      const isMonthOpen = autoExpandMode
        ? !transientCollapsedMonths.has(mg.ym)
        : expandedMonths.has(mg.ym);
      htmlParts.push(
        '<div class="month-header" data-ym="' + escHtml(mg.ym) + '">' +
          '<div class="mh-left">' +
            '<span class="mh-caret' + (isMonthOpen ? ' open' : '') + '">▶</span>' +
            '<span>' + escHtml(mg.title) + '</span>' +
            '<span class="mh-badge">' + mg.count + ' 趟</span>' +
          '</div>' +
          '<div class="mh-right">' + mg.km.toFixed(1) + ' km</div>' +
        '</div>'
      );
      if (!isMonthOpen) continue;

      for (const g of mg.days) {
        htmlParts.push(
          '<div class="day-header"><span class="' + (g.isToday ? 'today-dot' : '') + '">' + escHtml(g.title) + '</span><span>' +
          g.trips.length + ' 趟 · ' + g.km.toFixed(1) + ' km</span></div>'
        );
        for (const t of g.trips) {
          const names = tripDisplayNames(t);
          const isSel = t.id === selectedTripId;
          const isLive = t.status === "active";
          const dist = (Number(t.distance_km) || 0).toFixed(1);
          const dur = tripDurationMin(t, nowMs);
          const timeSpan = fmtHHMM(t.start_time_ms) + "–" + (isLive ? "今" : fmtHHMM(t.end_time_ms));
          const socSpan = fmtTripSocSpan(t.start_soc, t.end_soc);
          htmlParts.push(
            '<div class="trip-item' + (isSel ? ' selected' : '') + '" data-tid="' + t.id + '">' +
              '<div class="trip-route">' +
                (isLive ? '<span class="live-tag">进行中</span>' : '') +
                '<span>' + escHtml(names.s) + '</span>' +
                '<span class="arrow">→</span>' +
                '<span>' + escHtml(names.e) + '</span>' +
              '</div>' +
              '<div class="trip-meta">' +
                '<span>' + timeSpan + '</span>' +
                '<span class="trip-dist">' + dist + ' km</span>' +
                '<span>' + dur + ' 分钟</span>' +
                (socSpan ? '<span>' + socSpan + '</span>' : '') +
              '</div>' +
            '</div>'
          );
        }
      }
    }
    const prevScrollTop = container.scrollTop;
    container.innerHTML = htmlParts.join("");
    if (prevScrollTop > 0) container.scrollTop = prevScrollTop;
  }

  $("tripList").addEventListener("click", function(ev) {
    const mh = ev.target.closest(".month-header");
    if (mh) {
      const ym = mh.getAttribute("data-ym");
      if (!ym) return;
      const autoExpandMode = searchQuery.trim().length > 0 || filterDays > 0;
      if (autoExpandMode) {
        if (transientCollapsedMonths.has(ym)) transientCollapsedMonths.delete(ym);
        else transientCollapsedMonths.add(ym);
      } else {
        if (expandedMonths.has(ym)) expandedMonths.delete(ym);
        else expandedMonths.add(ym);
      }
      applyFiltersAndRenderList();
      return;
    }
    const card = ev.target.closest(".trip-item");
    if (!card) return;
    const tid = Number(card.getAttribute("data-tid"));
    if (tid) {
      $("sidebar").classList.remove("mobile-open");
      selectTrip(tid);
    }
  });

  $("searchInput").addEventListener("input", function(ev) {
    searchQuery = ev.target.value || "";
    transientCollapsedMonths.clear();
    applyFiltersAndRenderList();
  });

  $("rangeTabs").addEventListener("click", function(ev) {
    const btn = ev.target.closest(".filter-tab");
    if (!btn) return;
    const targetDays = Number(btn.getAttribute("data-days")) || 0;
    if (targetDays === 0) {
      const yearSummary = summarizeTripYears(allTrips);
      if (yearSummary.isMultiYear) {
        if (filterDays === 0) {
          yearDropdownOpen = !yearDropdownOpen;
        } else {
          filterDays = 0;
          transientCollapsedMonths.clear();
          yearDropdownOpen = Boolean(ev.target.closest(".mini-arrow"));
        }
      } else {
        filterDays = 0;
        selectedYear = "all";
        transientCollapsedMonths.clear();
        closeYearDropdown();
      }
    } else {
      filterDays = targetDays;
      transientCollapsedMonths.clear();
      closeYearDropdown();
    }
    applyFiltersAndRenderList();
  });

  $("yearDropdown").addEventListener("click", function(ev) {
    const item = ev.target.closest(".yd-item");
    if (!item) return;
    const picked = item.getAttribute("data-pick-year") || "all";
    selectedYear = picked;
    filterDays = 0;
    transientCollapsedMonths.clear();
    closeYearDropdown();
    const firstMatch = picked === "all"
      ? allTrips[0]
      : allTrips.find(t => t && t.start_time_ms && String(new Date(t.start_time_ms).getFullYear()) === String(picked));
    if (firstMatch && firstMatch.start_time_ms) {
      expandedMonths.add(fmtMonthKey(firstMatch.start_time_ms));
    }
    applyFiltersAndRenderList();
  });

  document.addEventListener("click", function(ev) {
    if (!yearDropdownOpen) return;
    if (!ev.target.closest("#sideControls")) {
      closeYearDropdown();
    }
  });
  document.addEventListener("keydown", function(ev) {
    if (ev.key !== "Escape") return;
    if (yearDropdownOpen) { closeYearDropdown(); return; }
    if ($("overlayModal").classList.contains("open")) { closeOverlayModal(); return; }
    if ($("officialStatsModal").classList.contains("open")) { closeOfficialStatsModal(); return; }
  });

  $("menuBtn").addEventListener("click", function() {
    $("sidebar").classList.toggle("mobile-open");
  });

  $("btnRefresh").addEventListener("click", function() {
    trackCache.clear();
    reloadAllData(true);
  });

  // ==================== 单趟轨迹点加载与详情渲染 ====================
  let currentBatterySummary = null;

  function pointPowerKw(pt) {
    if (!pt || pt.voltage_v == null || pt.current_a == null) return null;
    const v = Number(pt.voltage_v);
    const a = Number(pt.current_a);
    return (isFinite(v) && isFinite(a)) ? ((v * a) / 1000) : null;
  }

  function computeBatterySummary(pts) {
    if (!Array.isArray(pts) || !pts.length) return null;
    const volts = [], currs = [], pwrs = [], bTemps = [], cTemps = [];
    let anyThermal = false;
    const pwrSeries = new Array(pts.length).fill(null);
    const tempSeries = new Array(pts.length).fill(null);

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (!p) continue;
      if (p.voltage_v != null && isFinite(Number(p.voltage_v))) volts.push(Number(p.voltage_v));
      if (p.current_a != null && isFinite(Number(p.current_a))) currs.push(Number(p.current_a));
      const pk = pointPowerKw(p);
      if (pk != null) { pwrs.push(pk); pwrSeries[i] = pk; }
      if (p.battery_temp_c != null && isFinite(Number(p.battery_temp_c))) {
        const bt = Number(p.battery_temp_c);
        bTemps.push(bt);
        tempSeries[i] = bt;
      }
      if (p.interior_temp_c != null && isFinite(Number(p.interior_temp_c))) cTemps.push(Number(p.interior_temp_c));
      if (Number(p.thermal_active) === 1) anyThermal = true;
    }

    if (!volts.length && !currs.length && !bTemps.length && !cTemps.length) return null;

    const avg = arr => arr.reduce((s, x) => s + x, 0) / arr.length;
    const minVal = arr => {
      let m = arr[0];
      for (let i = 1; i < arr.length; i++) if (arr[i] < m) m = arr[i];
      return m;
    };
    const maxVal = arr => {
      let m = arr[0];
      for (let i = 1; i < arr.length; i++) if (arr[i] > m) m = arr[i];
      return m;
    };
    const maxAbsVal = arr => {
      let m = Math.abs(arr[0]);
      for (let i = 1; i < arr.length; i++) {
        const v = Math.abs(arr[i]);
        if (v > m) m = v;
      }
      return m;
    };
    const voltTxt = volts.length ? (avg(volts).toFixed(1) + " V") : "--";
    let currTxt = "--";
    if (currs.length) {
      const meanC = avg(currs);
      const peakC = maxAbsVal(currs);
      const peakFmt = peakC >= 10 ? String(Math.round(peakC)) : peakC.toFixed(1);
      currTxt = meanC.toFixed(1) + "/" + peakFmt + " A";
    }
    const bTempMin = bTemps.length ? minVal(bTemps) : 0;
    const bTempMax = bTemps.length ? maxVal(bTemps) : 1;
    const bTempTxt = bTemps.length ? (bTempMin.toFixed(1) + "~" + bTempMax.toFixed(1) + " °C") : "--";
    const cTempTxt = cTemps.length ? (minVal(cTemps).toFixed(1) + "~" + maxVal(cTemps).toFixed(1) + " °C") : "--";

    const maxDrive = pwrs.length ? Math.max(0, maxVal(pwrs)) : 0;
    const minRegen = pwrs.length ? Math.min(0, minVal(pwrs)) : 0;
    let peakTxt = "实时曲线";
    if (pwrs.length) {
      peakTxt = minRegen < -0.5
        ? ("峰 " + maxDrive.toFixed(1) + " / 回 " + minRegen.toFixed(1) + " kW")
        : ("峰值 " + maxDrive.toFixed(1) + " kW");
    }

    return {
      voltTxt,
      currTxt,
      bTempTxt,
      cTempTxt,
      peakTxt,
      anyThermal,
      hasPower: pwrs.length > 0,
      hasBatTemp: bTemps.length > 0,
      hasSpark: (pwrs.length >= 2 || bTemps.length >= 2),
      pwrMin: minRegen,
      pwrMax: pwrs.length ? Math.max(1, maxDrive) : 1,
      tempMin: bTempMin,
      tempMax: bTempMax,
      pwrSeries,
      tempSeries
    };
  }

  function updateBatterySectionForPoints(pts) {
    currentBatterySummary = computeBatterySummary(pts);
    const sec = $("dtBatterySection");
    if (!currentBatterySummary) {
      sec.classList.add("hidden");
      $("livePwrWrap").style.display = "none";
      $("liveBatTempWrap").style.display = "none";
      return;
    }
    $("dtVoltStat").textContent = currentBatterySummary.voltTxt;
    $("dtCurrStat").textContent = currentBatterySummary.currTxt;
    $("dtBatTempStat").textContent = currentBatterySummary.bTempTxt;
    $("dtCabinTempStat").textContent = currentBatterySummary.cTempTxt;
    $("dtPwrPeakTxt").textContent = currentBatterySummary.peakTxt;
    $("dtThermalBadge").classList.toggle("hidden", !currentBatterySummary.anyThermal);
    $("dtSparkWrap").style.display = currentBatterySummary.hasSpark ? "block" : "none";
    $("livePwrWrap").style.display = currentBatterySummary.hasPower ? "inline" : "none";
    $("liveBatTempWrap").style.display = currentBatterySummary.hasBatTemp ? "inline" : "none";
    sec.classList.remove("hidden");
    requestAnimationFrame(drawBatterySparkline);
  }

  function drawBatterySparkline() {
    if (!currentBatterySummary || !currentBatterySummary.hasSpark || !currentPoints.length) return;
    const sc = $("dtSparkCanvas");
    if (!sc) return;
    const rect = sc.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const sw = rect.width, sh = rect.height;
    const targetW = Math.floor(sw * dpr), targetH = Math.floor(sh * dpr);
    if (sc.width !== targetW || sc.height !== targetH) {
      sc.width = targetW;
      sc.height = targetH;
    }
    const sctx = sc.getContext("2d");
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.clearRect(0, 0, sw, sh);

    const n = currentPoints.length;
    const padX = 3, padY = 4;
    const innerW = Math.max(1, sw - padX * 2);
    const innerH = Math.max(1, sh - padY * 2);
    const xOf = idx => padX + (n > 1 ? (idx / (n - 1)) * innerW : innerW * 0.5);

    // 1. 功率面积折线（能量绿 #00C853，含 0 kW 基准虚线区分驱动与动能回收）
    if (currentBatterySummary.hasPower) {
      let pMin = currentBatterySummary.pwrMin;
      let pMax = currentBatterySummary.pwrMax;
      if (pMax - pMin < 1.0) pMax = pMin + 1.0;
      const yPwr = val => padY + (1 - (val - pMin) / (pMax - pMin)) * innerH;
      const yZero = yPwr(0);

      if (pMin < -0.2) {
        sctx.save();
        sctx.setLineDash([3, 3]);
        sctx.strokeStyle = "rgba(255,255,255,0.16)";
        sctx.lineWidth = 1;
        sctx.beginPath();
        sctx.moveTo(padX, yZero);
        sctx.lineTo(sw - padX, yZero);
        sctx.stroke();
        sctx.restore();
      }

      const ptsP = [];
      for (let i = 0; i < n; i++) {
        const v = currentBatterySummary.pwrSeries[i];
        if (v != null) ptsP.push({ x: xOf(i), y: yPwr(v) });
      }
      if (ptsP.length >= 2) {
        sctx.beginPath();
        sctx.moveTo(ptsP[0].x, yZero);
        for (let k = 0; k < ptsP.length; k++) sctx.lineTo(ptsP[k].x, ptsP[k].y);
        sctx.lineTo(ptsP[ptsP.length - 1].x, yZero);
        sctx.closePath();
        sctx.fillStyle = "rgba(0, 200, 83, 0.16)";
        sctx.fill();

        sctx.beginPath();
        sctx.moveTo(ptsP[0].x, ptsP[0].y);
        for (let k = 1; k < ptsP.length; k++) sctx.lineTo(ptsP[k].x, ptsP[k].y);
        sctx.strokeStyle = "#00c853";
        sctx.lineWidth = 1.6;
        sctx.stroke();
      }
    }

    // 2. 电池温度趋势线（暖琥珀 #F59E0B）
    if (currentBatterySummary.hasBatTemp) {
      let tMin = currentBatterySummary.tempMin;
      let tMax = currentBatterySummary.tempMax;
      if (tMax - tMin < 2.0) { tMin -= 1.0; tMax += 1.0; }
      const yTmp = val => padY + (1 - (val - tMin) / (tMax - tMin)) * innerH;
      const ptsT = [];
      for (let i = 0; i < n; i++) {
        const v = currentBatterySummary.tempSeries[i];
        if (v != null) ptsT.push({ x: xOf(i), y: yTmp(v) });
      }
      if (ptsT.length >= 2) {
        sctx.beginPath();
        sctx.moveTo(ptsT[0].x, ptsT[0].y);
        for (let k = 1; k < ptsT.length; k++) sctx.lineTo(ptsT[k].x, ptsT[k].y);
        sctx.strokeStyle = "#f59e0b";
        sctx.lineWidth = 1.4;
        sctx.stroke();
      }
    }

    // 3. 当前回放实时垂直游标
    if (n > 1) {
      const clamped = Math.max(0, Math.min(n - 1, progress));
      const cx = xOf(clamped);
      sctx.beginPath();
      sctx.moveTo(cx, 1);
      sctx.lineTo(cx, sh - 1);
      sctx.strokeStyle = "rgba(255, 255, 255, 0.78)";
      sctx.lineWidth = 1.2;
      sctx.stroke();
    }
  }

  async function selectTrip(tripId) {
    if (overlayActive) exitOverlayMode();
    livePollGeneration++;
    liveVehicleFocusPin = null;
    cancelLiveGlide();
    stopPlayback();
    selectedTripId = tripId;
    currentBatterySummary = null;
    $("dtBatterySection").classList.add("hidden");
    $("livePwrWrap").style.display = "none";
    $("liveBatTempWrap").style.display = "none";
    const trip = allTrips.find(t => t.id === tripId);
    if (trip && trip.start_time_ms) {
      expandedMonths.add(fmtMonthKey(trip.start_time_ms));
    }
    applyFiltersAndRenderList();
    if (!trip) return;
    renderDetailCard(trip);

    if (trackCache.has(tripId) && trip.status !== "active") {
      setTrackPoints(trackCache.get(tripId), trip);
      return;
    }

    const reqGen = livePollGeneration;
    $("mapToast").textContent = "正在加载轨迹点...";
    $("mapToast").style.display = "block";
    try {
      const res = await apiFetch("./api/tracks?trip_id=" + encodeURIComponent(tripId));
      if (reqGen !== livePollGeneration || selectedTripId !== tripId) return;
      const pts = (res && Array.isArray(res.points)) ? res.points : [];
      if (trip.status !== "active" && pts.length > 0) {
        trackCache.set(tripId, pts);
      }
      $("mapToast").style.display = pts.length ? "none" : "block";
      if (!pts.length) $("mapToast").textContent = trip.status === "active" ? "车辆刚起步，等待首个 GPS 轨迹点..." : "该行程暂无轨迹坐标点";
      setTrackPoints(pts, trip);
      if (trip.status === "active") {
        followCar = true;
        $("btnFollowCar").classList.add("active");
      }
    } catch (err) {
      if (reqGen === livePollGeneration) {
        $("mapToast").textContent = "加载轨迹失败：" + err.message;
      }
    }
  }

  // 行程开始前最近一次充电的有效电价（与魔搭充电账本同一口径）
  function lastChargePriceBefore(startMs) {
    const cycles = (chargeData && Array.isArray(chargeData.cycles)) ? chargeData.cycles : [];
    let hit = null;
    for (const c of cycles) {
      const t = Number(c.start_time_ms);
      if (!Number.isFinite(t) || t > Number(startMs || 0)) continue;
      const e = (c.ext && typeof c.ext === "object") ? c.ext : {};
      const p = e.price_per_kwh != null ? Number(e.price_per_kwh) : NaN;
      if (!Number.isFinite(p) || p <= 0) continue;
      if (!hit || t > hit.time_ms) hit = { price: p, time_ms: t };
    }
    return hit;
  }

  function renderDetailCard(trip) {
    const names = tripDisplayNames(trip);
    const nowRefMs = Date.now();
    const durMin = tripDurationMin(trip, nowRefMs);
    const dist = Number(trip.distance_km) || 0;
    const effEndMs = tripEffectiveEndMs(trip, nowRefMs);
    const durHours = Math.max(1 / 60, (effEndMs - trip.start_time_ms) / 3600000);
    const avgSpd = dist > 0 ? Math.round(dist / durHours) : 0;
    const maxSpd = Math.round(Number(trip.max_speed_kmh) || 0);
    const hasEc = trip.driver_ec_kwh != null && trip.ac_ec_kwh != null && trip.other_ec_kwh != null &&
      (Number(trip.driver_ec_kwh) > 0 || Number(trip.ac_ec_kwh) > 0 || Number(trip.other_ec_kwh) > 0);
    const socTxt = fmtSocUsedFallback(trip.start_soc, trip.end_soc);
    let estKwh = null;
    if (hasEc) {
      estKwh = Math.max(0, Number(trip.driver_ec_kwh) || 0) +
        Math.max(0, Number(trip.ac_ec_kwh) || 0) +
        Math.max(0, Number(trip.other_ec_kwh) || 0);
    } else if (trip.energy_kwh != null) {
      estKwh = Math.max(0, Number(trip.energy_kwh) || 0);
    }
    $("dtTitle").textContent = (trip.status === "active" ? "正在行驶中 · " : "") + fmtHHMM(trip.start_time_ms) + " 的行程";
    $("dtStopBtn").classList.toggle("hidden", trip.status !== "active");
    $("dtRoute").textContent = names.s + " → " + names.e;
    $("dtDist").textContent = dist.toFixed(1) + " km";
    $("dtDur").textContent = durMin + " 分钟";
    let idleSec = trip.idle_wait_sec;
    if (idleSec == null && currentPoints.length > 1) {
      let ms = 0, prev = null;
      for (const p of currentPoints) {
        const ts = Number(p.ts_ms), spd = p.speed_kmh;
        if (prev && spd === 0 && prev[1] === 0 && 0 < ts - prev[0] && ts - prev[0] <= 180000) ms += ts - prev[0];
        prev = [ts, spd];
      }
      idleSec = ms / 1000;
    }
    $("dtIdleWait").textContent = idleSec != null
      ? (idleSec < 60 ? Number(idleSec).toFixed(0) + " 秒" : (idleSec / 60).toFixed(1) + " 分钟") : "--";
    $("dtIdleWait").title = "相邻轨迹点速度均为 0 且间隔 ≤ 3 分钟的累计静止时长";
    $("dtAvgSpd").textContent = avgSpd + " km/h";
    $("dtMaxSpd").textContent = maxSpd + " km/h";
    $("dtSocUsed").textContent = socTxt;
    const tripSr = trip.sample_ratio_pct;
    $("dtSampleRatio").textContent = tripSr != null
      ? Number(tripSr).toFixed(1) + "% (" + (trip.sample_count || 0) + "/" + (trip.expected_sample_count || 0) + ")"
      : "--";
    $("dtSampleRatio").title = "实际成功采样次数 / 按 15 秒采样间隔应采次数（含首尾）";
    $("dtEstEc").textContent = estKwh != null && estKwh > 0 ? estKwh.toFixed(1) + " kWh" : "--";
    const lastPrice = lastChargePriceBefore(trip.start_time_ms);
    const tripCost = trip.est_cost_cny != null ? Number(trip.est_cost_cny) : null;
    if (estKwh != null && estKwh > 0 && (tripCost != null || lastPrice)) {
      $("dtEstCost").textContent = "¥" + (tripCost != null ? tripCost : estKwh * lastPrice.price).toFixed(2);
      $("dtEstCost").title = lastPrice
        ? "估算耗电 " + estKwh.toFixed(1) + " kWh × 上次充电电价 ¥" + lastPrice.price.toFixed(3)
          + "/kWh（" + fmtDateTimeFull(lastPrice.time_ms) + " 开始）"
        : "估算耗电 × 上次充电电价";
    } else {
      $("dtEstCost").textContent = "--";
      $("dtEstCost").title = "估算耗电 × 上次充电电价（此前无可用充电电价）";
    }
    $("dtPer100").innerHTML = estKwh != null && estKwh > 0 && dist > 0.05
      ? (estKwh / dist * 100).toFixed(1) + " <small>kWh/100km</small>" : "--";
    updateTripRangeMetrics(trip);

    const ecSec = $("dtEcSection");
    if (hasEc) {
      const dKwh = Math.max(0, Number(trip.driver_ec_kwh) || 0);
      const aKwh = Math.max(0, Number(trip.ac_ec_kwh) || 0);
      const oKwh = Math.max(0, Number(trip.other_ec_kwh) || 0);
      const sumKwh = dKwh + aKwh + oKwh;
      $("dtEcDriveVal").textContent = dKwh.toFixed(1) + " kWh";
      $("dtEcAcVal").textContent = aKwh.toFixed(1) + " kWh";
      $("dtEcOtherVal").textContent = oKwh.toFixed(1) + " kWh";
      if (sumKwh > 0.001) {
        const dPct = Math.round((dKwh / sumKwh) * 100);
        const aPct = Math.round((aKwh / sumKwh) * 100);
        const oPct = Math.max(0, 100 - dPct - aPct);
        $("dtEcDrivePct").textContent = dPct + "%";
        $("dtEcAcPct").textContent = aPct + "%";
        $("dtEcOtherPct").textContent = oPct + "%";
        $("dtEcSegDrive").style.width = ((dKwh / sumKwh) * 100).toFixed(1) + "%";
        $("dtEcSegAc").style.width = ((aKwh / sumKwh) * 100).toFixed(1) + "%";
        $("dtEcSegOther").style.width = ((oKwh / sumKwh) * 100).toFixed(1) + "%";
      } else {
        $("dtEcDrivePct").textContent = "0%";
        $("dtEcAcPct").textContent = "0%";
        $("dtEcOtherPct").textContent = "0%";
        $("dtEcSegDrive").style.width = "100%";
        $("dtEcSegAc").style.width = "0%";
        $("dtEcSegOther").style.width = "0%";
      }
      ecSec.classList.remove("hidden");
    } else {
      ecSec.classList.add("hidden");
    }

    const maskedVin = (statusData && statusData.session && statusData.session.vin_masked) || maskVinLocal(trip.vin);
    $("dtVin").textContent = "车辆 " + maskedVin;
    $("detailCard").classList.remove("hidden");
  }

  // 起止表显续航与续航达成率：优先 trips 落库值，历史行程用轨迹点首尾 remaining_range_km 兜底。
  function updateTripRangeMetrics(trip) {
    if (!trip) return;
    const dist = Number(trip.distance_km) || 0;
    let sRange = trip.start_range_km != null ? Number(trip.start_range_km) : null;
    let eRange = trip.end_range_km != null ? Number(trip.end_range_km) : null;
    if (sRange === null || eRange === null) {
      const pts = currentPoints.length ? currentPoints : (trackCache.get(trip.id) || []);
      const ranges = pts.map(p => Number(p.remaining_range_km)).filter(v => Number.isFinite(v) && v > 0);
      if (ranges.length) {
        if (sRange === null) sRange = ranges[0];
        if (eRange === null) eRange = ranges[ranges.length - 1];
      }
    }
    const fmtRange = v => (v != null && Number.isFinite(v) && v > 0) ? Math.round(v) + " km" : "--";
    $("dtStartRange").textContent = fmtRange(sRange);
    $("dtEndRange").textContent = fmtRange(eRange);
    $("dtRangeRate").textContent = (dist > 0 && sRange != null && eRange != null && sRange > eRange)
      ? (dist / (sRange - eRange) * 100).toFixed(1) + "%" : "--";
    // CLTC 起止续航与达成率独立落库（信号 3257），与表显续航同口径：行驶里程 / CLTC 续航消耗 × 100%。
    // 历史行程无该字段时显示 "--"，不借用表显续航推算。
    const sCltc = trip.start_cltc_range_km != null ? Number(trip.start_cltc_range_km) : null;
    const eCltc = trip.end_cltc_range_km != null ? Number(trip.end_cltc_range_km) : null;
    $("dtStartCltcRange").textContent = fmtRange(sCltc);
    $("dtEndCltcRange").textContent = fmtRange(eCltc);
    $("dtCltcRangeRate").textContent = (dist > 0 && sCltc != null && eCltc != null && sCltc > eCltc)
      ? (dist / (sCltc - eCltc) * 100).toFixed(1) + "%" : "--";
  }

  function maskVinLocal(v) {
    const s = String(v || "").trim();
    return s.length >= 8 ? (s.slice(0, 4) + "****" + s.slice(-4)) : (s || "--");
  }

  $("dtClose").addEventListener("click", function() {
    $("detailCard").classList.add("hidden");
  });

  $("dtStopBtn").addEventListener("click", async function() {
    if (!selectedTripId) return;
    const trip = allTrips.find(t => t.id === selectedTripId);
    if (!trip || trip.status !== "active") return;
    if (!window.confirm("车辆进入地库无信号时，车机可能仍显示行驶中。确认立即结束这趟行程吗？\n\n结束后云端按最后已知轨迹点收尾，并忽略车机冻结的旧数据，不会自动重新开单。")) return;
    try {
      const res = await apiFetch("./api/trips/stop", { method: "POST", json: { vin: trip.vin || "" } });
      if (!res.stopped) {
        window.alert(res.message || "当前没有进行中的行程");
        return;
      }
      window.alert("行程已手动结束（" + fmtHHMM(res.end_time_ms || trip.start_time_ms) + " 收尾）");
      await reloadAllData(true);
    } catch (err) {
      window.alert("结束行程失败：" + err.message);
    }
  });

  $("dtDeleteBtn").addEventListener("click", async function() {
    if (!selectedTripId) return;
    if (!window.confirm("确定从当前云端数据库永久删除这趟行程记录及轨迹点吗？")) return;
    try {
      await apiFetch("./api/trips/" + encodeURIComponent(selectedTripId) + "/delete", { method: "POST", json: {} });
      trackCache.delete(selectedTripId);
      selectedTripId = null;
      await reloadAllData(true);
    } catch (err) {
      window.alert("删除失败：" + err.message);
    }
  });

  // ==================== 高德矢量瓦片地图 + 60FPS 回放引擎 ====================
  function lon2bx(lon) { return ((lon + 180) / 360) * 256; }
  function lat2by(lat) {
    const rad = lat * Math.PI / 180;
    return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) * 128;
  }
  function bx2lon(bx) { return (bx / 256) * 360 - 180; }
  function by2lat(by) {
    const n = Math.PI - 2 * Math.PI * by / 256;
    return 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function speedColor(spd) {
    if (spd > 95) return "#15803d";
    if (spd >= 55) return "#16a34a";
    if (spd >= 30) return "#22c55e";
    if (spd >= 15) return "#f59e0b";
    return "#ef4444";
  }

  // 与手机 App (TrackReplayDialog) 同款向心 Catmull-Rom + 路口圆角 + 180° 掉头贝塞尔样条拟合
  function computeSplineControls(X, Y, refLat) {
    const n = X.length;
    const c1x = [], c1y = [], c2x = [], c2y = [];
    if (n < 2) return { c1x: c1x, c1y: c1y, c2x: c2x, c2y: c2y };
    const cosLat = Math.max(0.2, Math.cos(refLat * Math.PI / 180));
    const metersPerUnit = (40075016.686 * cosLat) / 256.0;
    const eps = 0.20 / metersPerUnit;
    const minRoadArm = 5.0 / metersPerUnit;
    const minCornerSpan = 15.0 / metersPerUnit;
    const maxTurnSpan = 360.0 / metersPerUnit;
    const maxUturnSpan = 160.0 / metersPerUnit;
    const minUturnSpan = 6.0 / metersPerUnit;
    const maxUturnArm = 95.0 / metersPerUnit;
    const maxGeneralArm = 85.0 / metersPerUnit;
    const TENSION = 0.85;
    const STRAIGHT_MIN_COS = 0.970;

    function findPrevDistinct(idx) {
      for (let k = idx - 1; k >= 0; k--) {
        if (Math.hypot(X[idx] - X[k], Y[idx] - Y[k]) > eps) return k;
      }
      return -1;
    }
    function findNextDistinct(idx) {
      for (let k = idx + 1; k < n; k++) {
        if (Math.hypot(X[k] - X[idx], Y[k] - Y[idx]) > eps) return k;
      }
      return -1;
    }

    const lockedStartX = new Array(n - 1).fill(NaN);
    const lockedStartY = new Array(n - 1).fill(NaN);
    const lockedEndX = new Array(n - 1).fill(NaN);
    const lockedEndY = new Array(n - 1).fill(NaN);

    for (let i = 0; i < n - 1; i++) {
      const p0x = X[i], p0y = Y[i];
      const p1x = X[i + 1], p1y = Y[i + 1];
      const dx = p1x - p0x, dy = p1y - p0y;
      const segLen = Math.hypot(dx, dy);
      if (segLen <= eps) {
        c1x.push(p0x); c1y.push(p0y);
        c2x.push(p1x); c2y.push(p1y);
        continue;
      }
      const prevIdx = findPrevDistinct(i);
      const nextIdx = findNextDistinct(i + 1);
      const cx = dx / segLen, cy = dy / segLen;
      let hasIn = false, uInX = cx, uInY = cy, isStraightApproach = true;
      if (prevIdx >= 0) {
        const vx = p0x - X[prevIdx], vy = p0y - Y[prevIdx];
        const len = Math.hypot(vx, vy);
        if (len >= minRoadArm) {
          hasIn = true; uInX = vx / len; uInY = vy / len;
          const prev2Idx = findPrevDistinct(prevIdx);
          if (prev2Idx >= 0) {
            const v2x = X[prevIdx] - X[prev2Idx], v2y = Y[prevIdx] - Y[prev2Idx];
            const len2 = Math.hypot(v2x, v2y);
            if (len2 >= minRoadArm) isStraightApproach = ((v2x * uInX + v2y * uInY) / len2) >= STRAIGHT_MIN_COS;
          }
        }
      }
      let hasOut = false, uOutX = cx, uOutY = cy, isStraightExit = true;
      if (nextIdx >= 0) {
        const vx = X[nextIdx] - p1x, vy = Y[nextIdx] - p1y;
        const len = Math.hypot(vx, vy);
        if (len >= minRoadArm) {
          hasOut = true; uOutX = vx / len; uOutY = vy / len;
          const next2Idx = findNextDistinct(nextIdx);
          if (next2Idx >= 0) {
            const v2x = X[next2Idx] - X[nextIdx], v2y = Y[next2Idx] - Y[nextIdx];
            const len2 = Math.hypot(v2x, v2y);
            if (len2 >= minRoadArm) isStraightExit = ((uOutX * v2x + uOutY * v2y) / len2) >= STRAIGHT_MIN_COS;
          }
        }
      }

      const prevWasLocked = i > 0 && !isNaN(lockedEndX[i - 1]);
      if (!prevWasLocked) {
        if (hasIn && hasOut && segLen >= minUturnSpan && segLen <= maxUturnSpan) {
          const dotInOut = Math.max(-1, Math.min(1, uInX * uOutX + uInY * uOutY));
          const dotInChord = uInX * cx + uInY * cy;
          const dotChordOut = cx * uOutX + cy * uOutY;
          if (dotInOut < -0.35 && dotInChord > -0.75 && dotChordOut > -0.75) {
            const alongIn = dx * uInX + dy * uInY;
            const lateralW = Math.hypot(dx - alongIn * uInX, dy - alongIn * uInY);
            const radius = Math.max(lateralW * 0.5, segLen * 0.25);
            const bezierArc = (4.0 / 3.0) * radius;
            const armCap = Math.min(segLen * 1.35, maxUturnArm);
            const arm0 = Math.max(segLen * 0.25, Math.min(armCap, Math.max(0, alongIn) + bezierArc));
            const arm1 = Math.max(segLen * 0.25, Math.min(armCap, Math.max(0, -alongIn) + bezierArc));
            lockedStartX[i] = uInX; lockedStartY[i] = uInY;
            lockedEndX[i] = uOutX; lockedEndY[i] = uOutY;
            c1x.push(p0x + arm0 * uInX); c1y.push(p0y + arm0 * uInY);
            c2x.push(p1x - arm1 * uOutX); c2y.push(p1y - arm1 * uOutY);
            continue;
          }
        }
        if (hasIn && hasOut && isStraightApproach && isStraightExit && segLen >= minCornerSpan && segLen <= maxTurnSpan) {
          const cross1 = uInX * cy - uInY * cx;
          const cross2 = cx * uOutY - cy * uOutX;
          const denom = uInX * uOutY - uInY * uOutX;
          const dotInOutRaw = uInX * uOutX + uInY * uOutY;
          if (cross1 * cross2 > 1e-4 && Math.abs(denom) > 0.45 && dotInOutRaw <= 0.885) {
            const s0 = (dx * uOutY - dy * uOutX) / denom;
            const s1 = (uInX * dy - uInY * dx) / denom;
            if (s0 > 0 && s1 > 0 && s0 <= segLen * 1.85 && s1 <= segLen * 1.85) {
              const dotInOut = Math.max(-0.95, Math.min(0.95, dotInOutRaw));
              const theta = Math.acos(dotInOut);
              const tanHalf = Math.max(1e-4, Math.tan(theta * 0.5));
              const kappa = Math.max(0.38, Math.min(0.67, (4.0 / 3.0) * (Math.tan(theta * 0.25) / tanHalf)));
              const rTurn = Math.min(s0, s1);
              const arm0 = Math.max(segLen * 0.12, Math.min(segLen * 0.92, s0 - (1.0 - kappa) * rTurn));
              const arm1 = Math.max(segLen * 0.12, Math.min(segLen * 0.92, s1 - (1.0 - kappa) * rTurn));
              lockedStartX[i] = uInX; lockedStartY[i] = uInY;
              lockedEndX[i] = uOutX; lockedEndY[i] = uOutY;
              c1x.push(p0x + arm0 * uInX); c1y.push(p0y + arm0 * uInY);
              c2x.push(p1x - arm1 * uOutX); c2y.push(p1y - arm1 * uOutY);
              continue;
            }
          }
        }
      }

      const pPrevX = prevIdx >= 0 ? X[prevIdx] : (p0x - dx);
      const pPrevY = prevIdx >= 0 ? Y[prevIdx] : (p0y - dy);
      const pNextX = nextIdx >= 0 ? X[nextIdx] : (p1x + dx);
      const pNextY = nextIdx >= 0 ? Y[nextIdx] : (p1y + dy);
      const dt0 = Math.sqrt(Math.max(Math.hypot(p0x - pPrevX, p0y - pPrevY), eps));
      const dt1 = Math.sqrt(segLen);
      const dt2 = Math.sqrt(Math.max(Math.hypot(pNextX - p1x, pNextY - p1y), eps));

      let m0x = TENSION * dt1 * ((p0x - pPrevX) / dt0 - (p1x - pPrevX) / (dt0 + dt1) + dx / dt1);
      let m0y = TENSION * dt1 * ((p0y - pPrevY) / dt0 - (p1y - pPrevY) / (dt0 + dt1) + dy / dt1);
      let m1x = TENSION * dt1 * (dx / dt1 - (pNextX - p0x) / (dt1 + dt2) + (pNextX - p1x) / dt2);
      let m1y = TENSION * dt1 * (dy / dt1 - (pNextY - p0y) / (dt1 + dt2) + (pNextY - p1y) / dt2);

      const maxTan = Math.min(segLen * 1.10, maxGeneralArm * 3.0);
      const m0Len = Math.hypot(m0x, m0y);
      if (m0Len > maxTan && m0Len > 1e-12) { const sc = maxTan / m0Len; m0x *= sc; m0y *= sc; }
      const m1Len = Math.hypot(m1x, m1y);
      if (m1Len > maxTan && m1Len > 1e-12) { const sc = maxTan / m1Len; m1x *= sc; m1y *= sc; }

      c1x.push(p0x + m0x / 3.0); c1y.push(p0y + m0y / 3.0);
      c2x.push(p1x - m1x / 3.0); c2y.push(p1y - m1y / 3.0);
    }

    for (let i = 0; i < n - 1; i++) {
      const segLen = Math.hypot(X[i + 1] - X[i], Y[i + 1] - Y[i]);
      if (segLen <= eps) continue;
      const arm = Math.min(segLen * (TENSION / 3.0), maxGeneralArm);
      if (i > 0 && isNaN(lockedStartX[i]) && !isNaN(lockedEndX[i - 1])) {
        c1x[i] = X[i] + arm * lockedEndX[i - 1];
        c1y[i] = Y[i] + arm * lockedEndY[i - 1];
      }
      if (i + 1 < n - 1 && isNaN(lockedEndX[i]) && !isNaN(lockedStartX[i + 1])) {
        c2x[i] = X[i + 1] - arm * lockedStartX[i + 1];
        c2y[i] = Y[i + 1] - arm * lockedStartY[i + 1];
      }
    }
    return { c1x, c1y, c2x, c2y };
  }

  function rebuildSplineControls() {
    const refLat = currentPoints.length ? (Number(currentPoints[0].lat) || 30.0) : 30.0;
    const c = computeSplineControls(BASE_X, BASE_Y, refLat);
    SEG_C1X.length = 0; SEG_C1Y.length = 0; SEG_C2X.length = 0; SEG_C2Y.length = 0;
    for (let i = 0; i < c.c1x.length; i++) {
      SEG_C1X.push(c.c1x[i]); SEG_C1Y.push(c.c1y[i]);
      SEG_C2X.push(c.c2x[i]); SEG_C2Y.push(c.c2y[i]);
    }
  }

  function interpolatePoint(prog) {
    if (!BASE_X.length) return null;
    if (BASE_X.length === 1) {
      return { i0: 0, i1: 0, t: 0, bx: BASE_X[0], by: BASE_Y[0], q0x: BASE_X[0], q0y: BASE_Y[0], r0x: BASE_X[0], r0y: BASE_Y[0], tx: 0, ty: 0 };
    }
    const maxI = BASE_X.length - 1;
    const clamped = Math.max(0, Math.min(maxI, prog));
    if (clamped >= maxI) {
      const lastSeg = maxI - 1;
      let tx = BASE_X[maxI] - (lastSeg < SEG_C2X.length ? SEG_C2X[lastSeg] : BASE_X[lastSeg]);
      let ty = BASE_Y[maxI] - (lastSeg < SEG_C2Y.length ? SEG_C2Y[lastSeg] : BASE_Y[lastSeg]);
      if (Math.hypot(tx, ty) <= 1e-11) {
        tx = BASE_X[maxI] - BASE_X[lastSeg];
        ty = BASE_Y[maxI] - BASE_Y[lastSeg];
      }
      return { i0: maxI, i1: maxI, t: 0, bx: BASE_X[maxI], by: BASE_Y[maxI], q0x: BASE_X[maxI], q0y: BASE_Y[maxI], r0x: BASE_X[maxI], r0y: BASE_Y[maxI], tx, ty };
    }
    const i0 = Math.floor(clamped);
    const i1 = Math.min(maxI, i0 + 1);
    const t = clamped - i0;
    const p0x = BASE_X[i0], p0y = BASE_Y[i0];
    const p1x = BASE_X[i1], p1y = BASE_Y[i1];
    const c1x = i0 < SEG_C1X.length ? SEG_C1X[i0] : p0x;
    const c1y = i0 < SEG_C1Y.length ? SEG_C1Y[i0] : p0y;
    const c2x = i0 < SEG_C2X.length ? SEG_C2X[i0] : p1x;
    const c2y = i0 < SEG_C2Y.length ? SEG_C2Y[i0] : p1y;

    const q0x = p0x + (c1x - p0x) * t;
    const q0y = p0y + (c1y - p0y) * t;
    const q1x = c1x + (c2x - c1x) * t;
    const q1y = c1y + (c2y - c1y) * t;
    const q2x = c2x + (p1x - c2x) * t;
    const q2y = c2y + (p1y - c2y) * t;
    const r0x = q0x + (q1x - q0x) * t;
    const r0y = q0y + (q1y - q0y) * t;
    const r1x = q1x + (q2x - q1x) * t;
    const r1y = q1y + (q2y - q1y) * t;
    const bx = r0x + (r1x - r0x) * t;
    const by = r0y + (r1y - r0y) * t;
    let tx = r1x - r0x;
    let ty = r1y - r0y;
    if (Math.hypot(tx, ty) <= 1e-11) {
      tx = p1x - p0x;
      ty = p1y - p0y;
    }
    return { i0, i1, t, bx, by, q0x, q0y, r0x, r0y, tx, ty };
  }

  function shortestAngleDiff(from, to) {
    let diff = (to - from + Math.PI) % (Math.PI * 2) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return diff;
  }

  function syncHeadingImmediate(prog) {
    const interp = interpolatePoint(prog);
    if (!interp) return;
    if (Math.hypot(interp.tx, interp.ty) > 1e-10) {
      curAngle = Math.atan2(interp.ty, interp.tx);
      angleInitialized = true;
      return;
    }
    const n = BASE_X.length;
    if (n < 2) return;
    const idx = Math.max(0, Math.min(n - 1, Math.round(prog)));
    for (let k = idx; k < n - 1; k++) {
      const dx = BASE_X[k + 1] - BASE_X[k], dy = BASE_Y[k + 1] - BASE_Y[k];
      if (Math.hypot(dx, dy) > 1e-10) { curAngle = Math.atan2(dy, dx); angleInitialized = true; return; }
    }
    for (let k = idx; k >= 1; k--) {
      const dx = BASE_X[k] - BASE_X[k - 1], dy = BASE_Y[k] - BASE_Y[k - 1];
      if (Math.hypot(dx, dy) > 1e-10) { curAngle = Math.atan2(dy, dx); angleInitialized = true; return; }
    }
  }

  function setFollowCar(enabled) {
    followCar = !!enabled;
    $("btnFollowCar").classList.toggle("active", followCar);
    if (followCar && currentPoints.length > 0) {
      const interp = interpolatePoint(progress);
      if (interp) {
        centerLon = bx2lon(interp.bx);
        centerLat = by2lat(interp.by);
        if (zoom < 14.8) zoom = 15.2;
        renderMap();
      }
    }
  }

  function setTrackPoints(pts, trip) {
    cancelLiveGlide();
    currentPoints = pts;
    currentTripIsLive = !!(trip && trip.status === "active");
    BASE_X.length = 0; BASE_Y.length = 0; SEG_COLORS.length = 0;
    for (let i = 0; i < pts.length; i++) {
      BASE_X.push(lon2bx(pts[i].lon));
      BASE_Y.push(lat2by(pts[i].lat));
      SEG_COLORS.push(speedColor(Number(pts[i].speed_kmh) || 0));
    }
    rebuildSplineControls();
    angleInitialized = false;
    updateTripRangeMetrics(trip);
    updateBatterySectionForPoints(pts);

    if (pts.length > 0) {
      progress = pts.length - 1; // 默认首次展示全段完整轨迹（点播放从 0 起播）
      syncHeadingImmediate(progress);
      const totalSec = Math.max(1, ((pts[pts.length - 1].ts_ms || 0) - (pts[0].ts_ms || 0)) / 1000);
      // 1x 基准对应真实行车秒数推进，×30 倍速即 15 分钟车程 30 秒播完
      basePtsPerSec = Math.max(0.08, (pts.length - 1) / totalSec);
      $("playbackDock").classList.remove("hidden");
      updatePlaybackHud();
      fitBounds();
    } else {
      $("playbackDock").classList.add("hidden");
      renderMap();
    }
  }

  function appendLiveTrackPoints(deltaPts, trip, shouldGlide) {
    if (!Array.isArray(deltaPts) || !deltaPts.length) return;
    const cleanDelta = deltaPts.filter(isValidTrackCoord);
    if (!cleanDelta.length) return;
    if (!currentPoints.length) {
      $("mapToast").style.display = "none";
      setTrackPoints(cleanDelta, trip);
      followCar = true;
      $("btnFollowCar").classList.add("active");
      return;
    }

    const prevProg = progress;
    for (let i = 0; i < cleanDelta.length; i++) {
      const p = cleanDelta[i];
      const latNum = Number(p.lat);
      const lonNum = Number(p.lon);
      currentPoints.push(p);
      BASE_X.push(lon2bx(lonNum));
      BASE_Y.push(lat2by(latNum));
      SEG_COLORS.push(speedColor(Number(p.speed_kmh) || 0));
    }
    rebuildSplineControls();
    const totalSec = Math.max(1, ((currentPoints[currentPoints.length - 1].ts_ms || 0) - (currentPoints[0].ts_ms || 0)) / 1000);
    basePtsPerSec = Math.max(0.08, (currentPoints.length - 1) / totalSec);
    updateTripRangeMetrics(trip);
    $("playbackDock").classList.remove("hidden");
    updateBatterySectionForPoints(currentPoints);

    const targetProg = currentPoints.length - 1;
    if (!shouldGlide || playing || targetProg <= prevProg) {
      updatePlaybackHud();
      renderMap();
      return;
    }

    cancelLiveGlide();
    const startProg = prevProg;
    const startPerf = performance.now();
    function stepLiveGlide(nowPerf) {
      const u = Math.min(1, Math.max(0, (nowPerf - startPerf) / LIVE_GLIDE_MS));
      const eased = 1 - Math.pow(1 - u, 3);
      progress = startProg + (targetProg - startProg) * eased;
      const interp = interpolatePoint(progress);
      if (interp) {
        if (Math.hypot(interp.tx, interp.ty) > 1e-10) {
          const targetAngle = Math.atan2(interp.ty, interp.tx);
          if (!angleInitialized) {
            curAngle = targetAngle;
            angleInitialized = true;
          } else {
            curAngle += shortestAngleDiff(curAngle, targetAngle) * 0.22;
          }
        }
        if (followCar) {
          const targetLat = by2lat(interp.by);
          const targetLon = bx2lon(interp.bx);
          centerLat += (targetLat - centerLat) * 0.22;
          centerLon += (targetLon - centerLon) * 0.22;
        }
      }
      updatePlaybackHud();
      renderMap();
      if (u < 1) {
        liveGlideRafId = requestAnimationFrame(stepLiveGlide);
      } else {
        progress = targetProg;
        liveGlideRafId = 0;
        updatePlaybackHud();
        renderMap();
      }
    }
    liveGlideRafId = requestAnimationFrame(stepLiveGlide);
  }

  function fitBounds() {
    if (!currentPoints.length) { renderMap(); return; }
    let minX = 256, maxX = 0, minY = 256, maxY = 0;
    for (let i = 0; i < BASE_X.length; i++) {
      if (BASE_X[i] < minX) minX = BASE_X[i];
      if (BASE_X[i] > maxX) maxX = BASE_X[i];
      if (BASE_Y[i] < minY) minY = BASE_Y[i];
      if (BASE_Y[i] > maxY) maxY = BASE_Y[i];
    }
    for (let i = 0; i < SEG_C1X.length; i++) {
      if (SEG_C1X[i] < minX) minX = SEG_C1X[i];
      if (SEG_C1X[i] > maxX) maxX = SEG_C1X[i];
      if (SEG_C1Y[i] < minY) minY = SEG_C1Y[i];
      if (SEG_C1Y[i] > maxY) maxY = SEG_C1Y[i];
      if (SEG_C2X[i] < minX) minX = SEG_C2X[i];
      if (SEG_C2X[i] > maxX) maxX = SEG_C2X[i];
      if (SEG_C2Y[i] < minY) minY = SEG_C2Y[i];
      if (SEG_C2Y[i] > maxY) maxY = SEG_C2Y[i];
    }
    centerLon = bx2lon((minX + maxX) * 0.5);
    centerLat = by2lat((minY + maxY) * 0.5);
    const spanX = Math.max(1e-6, maxX - minX);
    const spanY = Math.max(1e-6, maxY - minY);
    const padW = Math.max(120, (viewW - 310) * 0.72);
    const padH = Math.max(120, (viewH - 110) * 0.70);
    zoom = Math.max(4, Math.min(16.6, Math.min(Math.log2(padW / spanX), Math.log2(padH / spanY))));
    renderMap();
  }

  function bakeDarkTile(img) {
    try {
      const w = img.naturalWidth || 256, h = img.naturalHeight || 256;
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const bctx = c.getContext("2d");
      bctx.filter = "invert(92%) hue-rotate(180deg) brightness(0.90) contrast(1.05)";
      bctx.drawImage(img, 0, 0, w, h);
      return c;
    } catch (_e) { return img; }
  }

  // 底图瓦片类型：road=普通路网（浅色/深色烘焙），sat=卫星影像（高德 webst style=6），
  // satLabel=卫星影像上的透明道路/地名注记层（webst style=8）。
  function getTile(tx, ty, tz, kind) {
    const layer = kind || "road";
    const key = layer === "road"
      ? (mapDark ? "D:" : "L:") + tz + "/" + tx + "/" + ty
      : layer + ":" + tz + "/" + tx + "/" + ty;
    let entry = tileCache.get(key);
    if (entry) return entry;
    const img = new Image();
    img.crossOrigin = "anonymous";
    const sub = ((tx + ty) & 3) + 1;
    entry = { drawable: img, loaded: false };
    tileCache.set(key, entry);
    if (tileCache.size > 360) tileCache.delete(tileCache.keys().next().value);
    img.onload = function() {
      entry.drawable = (layer === "road" && mapDark) ? bakeDarkTile(img) : img;
      entry.loaded = true;
      requestAnimationFrame(renderMap);
    };
    if (layer === "sat") {
      img.src = "https://webst0" + sub + ".is.autonavi.com/appmaptile?style=6&x=" + tx + "&y=" + ty + "&z=" + tz;
    } else if (layer === "satLabel") {
      img.src = "https://webst0" + sub + ".is.autonavi.com/appmaptile?style=8&x=" + tx + "&y=" + ty + "&z=" + tz;
    } else {
      img.src = "https://webrd0" + sub + ".is.autonavi.com/appmaptile?lang=zh_cn&size=1&scl=1&style=8&x=" + tx + "&y=" + ty + "&z=" + tz;
    }
    return entry;
  }

  function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    viewW = Math.max(1, rect.width);
    viewH = Math.max(1, rect.height);
    canvas.width = Math.floor(viewW * dpr);
    canvas.height = Math.floor(viewH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderMap();
    drawBatterySparkline();
  }
  window.addEventListener("resize", resizeCanvas);

  function renderMap() {
    ctx.fillStyle = mapSatellite ? "#1b222c" : (mapDark ? "#151921" : "#eaeef2");
    ctx.fillRect(0, 0, viewW, viewH);

    const worldScale = Math.pow(2, zoom);
    const cBx = lon2bx(centerLon);
    const cBy = lat2by(centerLat);
    const halfW = viewW * 0.5, halfH = viewH * 0.5;

    const tz = Math.max(3, Math.min(18, Math.round(zoom)));
    const tileScale = Math.pow(2, zoom - tz);
    const tileSize = 256 * tileScale;
    const cxPx = cBx * worldScale, cyPx = cBy * worldScale;
    const minTx = Math.floor((cxPx - halfW) / tileSize), maxTx = Math.floor((cxPx + halfW) / tileSize);
    const minTy = Math.floor((cyPx - halfH) / tileSize), maxTy = Math.floor((cyPx + halfH) / tileSize);
    const maxTileIdx = (1 << tz) - 1;

    const drawTileLayer = (kind) => {
      for (let tx = minTx; tx <= maxTx; tx++) {
        if (tx < 0 || tx > maxTileIdx) continue;
        for (let ty = minTy; ty <= maxTy; ty++) {
          if (ty < 0 || ty > maxTileIdx) continue;
          const entry = getTile(tx, ty, tz, kind);
          const dx = tx * tileSize - cxPx + halfW;
          const dy = ty * tileSize - cyPx + halfH;
          if (entry.loaded) {
            ctx.drawImage(entry.drawable, dx, dy, tileSize + 0.6, tileSize + 0.6);
          }
        }
      }
    };
    drawTileLayer(mapSatellite ? "sat" : "road");
    if (mapSatellite) drawTileLayer("satLabel");

    const sx = (bx) => (bx - cBx) * worldScale + halfW;
    const sy = (by) => (by - cBy) * worldScale + halfH;

    if (overlayActive && overlayTripsData) {
      drawOverlayTracks(sx, sy);
      return;
    }

    function fillPillPath(x, y, w, h, r) {
      const rr = Math.min(r, w * 0.5, h * 0.5);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.lineTo(x + w - rr, y);
      ctx.arcTo(x + w, y, x + w, y + rr, rr);
      ctx.lineTo(x + w, y + h - rr);
      ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
      ctx.lineTo(x + rr, y + h);
      ctx.arcTo(x, y + h, x, y + h - rr, rr);
      ctx.lineTo(x, y + rr);
      ctx.arcTo(x, y, x + rr, y, rr);
      ctx.closePath();
    }

    function drawLiveFocusMarker() {
      if (!liveVehicleFocusPin || !isValidTrackCoord(liveVehicleFocusPin)) return;
      const fx = sx(lon2bx(Number(liveVehicleFocusPin.lon)));
      const fy = sy(lat2by(Number(liveVehicleFocusPin.lat)));
      ctx.save();
      ctx.beginPath();
      ctx.arc(fx, fy, 18, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(0, 200, 83, 0.22)";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(fx, fy, 11, 0, Math.PI * 2);
      ctx.fillStyle = "#00C853";
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 10px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("车", fx, fy + 0.5);

      const lbl = "当前车辆 · " + (liveVehicleFocusPin.label || "已驻车");
      ctx.font = "bold 11px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
      const padX = 9, pillH = 23;
      const pillW = Math.ceil(padX * 2 + ctx.measureText(lbl).width);
      const px = Math.max(8, Math.min(viewW - pillW - 8, fx - pillW * 0.5));
      const pyAbove = fy - 20 - pillH;
      const py = pyAbove < 14 ? Math.min(viewH - pillH - 8, fy + 20) : pyAbove;
      fillPillPath(px, py, pillW, pillH, pillH * 0.5);
      ctx.fillStyle = (mapDark || mapSatellite) ? "rgba(18, 22, 29, 0.94)" : "rgba(22, 27, 34, 0.90)";
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(0, 200, 83, 0.55)";
      ctx.stroke();
      ctx.fillStyle = "#4ade80";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(lbl, px + padX, py + pillH * 0.5 + 0.5);
      ctx.restore();
    }

    if (!currentPoints.length) {
      drawLiveFocusMarker();
      return;
    }

    // 1. 全段圆弧贝塞尔平滑底轨（深色外描边底衬 + 浅底轨，路口圆角与 180° 掉头与手机 App 完全一致）
    const interp = interpolatePoint(progress);
    if (currentPoints.length >= 2) {
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(sx(BASE_X[0]), sy(BASE_Y[0]));
      for (let i = 1; i < BASE_X.length; i++) {
        const seg = i - 1;
        ctx.bezierCurveTo(
          sx(SEG_C1X[seg]), sy(SEG_C1Y[seg]),
          sx(SEG_C2X[seg]), sy(SEG_C2Y[seg]),
          sx(BASE_X[i]), sy(BASE_Y[i])
        );
      }
      ctx.strokeStyle = (mapDark || mapSatellite) ? "rgba(0,0,0,0.55)" : "rgba(25,40,30,0.30)";
      ctx.lineWidth = 7.5;
      ctx.stroke();

      ctx.strokeStyle = (mapDark || mapSatellite) ? "rgba(255,255,255,0.20)" : "rgba(100,116,139,0.26)";
      ctx.lineWidth = 5.0;
      ctx.stroke();

      // 2. 已播放区间按真实车速平滑分段着色（相邻同色段合并绘制 + De Casteljau 精确尾部微段）
      if (interp) {
        ctx.lineWidth = 5.0;
        let i = 1;
        while (i <= interp.i0) {
          const batchColor = SEG_COLORS[i];
          ctx.beginPath();
          ctx.moveTo(sx(BASE_X[i - 1]), sy(BASE_Y[i - 1]));
          while (i <= interp.i0 && SEG_COLORS[i] === batchColor) {
            const seg = i - 1;
            ctx.bezierCurveTo(
              sx(SEG_C1X[seg]), sy(SEG_C1Y[seg]),
              sx(SEG_C2X[seg]), sy(SEG_C2Y[seg]),
              sx(BASE_X[i]), sy(BASE_Y[i])
            );
            i++;
          }
          ctx.strokeStyle = batchColor;
          ctx.stroke();
        }
        if (interp.t > 0.001 && interp.i0 < BASE_X.length - 1) {
          ctx.beginPath();
          ctx.moveTo(sx(BASE_X[interp.i0]), sy(BASE_Y[interp.i0]));
          ctx.bezierCurveTo(
            sx(interp.q0x), sy(interp.q0y),
            sx(interp.r0x), sy(interp.r0y),
            sx(interp.bx), sy(interp.by)
          );
          ctx.strokeStyle = SEG_COLORS[interp.i1];
          ctx.stroke();
        }
      }
    }

    // 3. 与手机 App 同款「起」/「终」圆标
    function drawPin(px, py, label, bg) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, 11, 0, Math.PI * 2);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "bold 10px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, px, py + 0.5);
      ctx.restore();
    }

    drawPin(sx(BASE_X[0]), sy(BASE_Y[0]), "起", "#00C853");
    if (!currentTripIsLive && BASE_X.length >= 2) {
      const last = BASE_X.length - 1;
      drawPin(sx(BASE_X[last]), sy(BASE_Y[last]), "终", "#FF3B30");
    }

    // 4. 与手机 App 同款：平滑转向燕尾导航箭头 + 水平悬浮实时车速胶囊（● XX km/h）
    const showActiveCar = interp && (currentTripIsLive || playing || progress < BASE_X.length - 1 - 1e-4);
    if (showActiveCar) {
      const cx = sx(interp.bx);
      const cy = sy(interp.by);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(curAngle);
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(0, 200, 83, 0.24)";
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(10, 0);
      ctx.lineTo(-7, -6);
      ctx.lineTo(-4, 0);
      ctx.lineTo(-7, 6);
      ctx.closePath();
      ctx.fillStyle = "#00C853";
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#FFFFFF";
      ctx.stroke();
      ctx.restore();

      const lastIdx = currentPoints.length - 1;
      const isTerminalStop = !currentTripIsLive && currentPoints.length >= 2;
      const s0 = (isTerminalStop && interp.i0 === lastIdx) ? 0 : (Number(currentPoints[interp.i0].speed_kmh) || 0);
      const s1 = (isTerminalStop && interp.i1 === lastIdx) ? 0 : (Number(currentPoints[interp.i1].speed_kmh) || 0);
      const curSpd = (isTerminalStop && progress >= lastIdx - 1e-4) ? 0 : Math.max(0, s0 + (s1 - s0) * interp.t);
      const spdText = Math.round(curSpd) + " km/h";
      const dotColor = speedColor(curSpd);

      ctx.save();
      ctx.font = "bold 11px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
      const padX = 8, dotR = 3.2, gap = 5, pillH = 22;
      const textW = ctx.measureText(spdText).width;
      const pillW = Math.ceil(padX * 2 + dotR * 2 + gap + textW);
      const px = Math.max(8, Math.min(viewW - pillW - 8, cx - pillW * 0.5));
      const pyAbove = cy - 18 - pillH;
      const py = pyAbove < 16 ? Math.min(viewH - pillH - 8, cy + 18) : pyAbove;

      fillPillPath(px, py, pillW, pillH, pillH * 0.5);
      ctx.fillStyle = (mapDark || mapSatellite) ? "rgba(18, 20, 25, 0.90)" : "rgba(24, 28, 34, 0.86)";
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = (mapDark || mapSatellite) ? "rgba(255, 255, 255, 0.24)" : "rgba(255, 255, 255, 0.36)";
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px + padX + dotR, py + pillH * 0.5, dotR, 0, Math.PI * 2);
      ctx.fillStyle = dotColor;
      ctx.fill();

      ctx.fillStyle = "#FFFFFF";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(spdText, px + padX + dotR * 2 + gap, py + pillH * 0.5 + 0.5);
      ctx.restore();
    }

    if (liveVehicleFocusPin && !currentTripIsLive) {
      drawLiveFocusMarker();
    }
  }

  async function focusLiveVehicleOnMap() {
    const src = liveVehicleData || (statusData && statusData.live_vehicle) || null;
    const info = formatLiveVehicleTelemetry(src, allTrips, Date.now());
    if (!info || !info.hasCoords) return;
    if (info.activeTripId) {
      liveVehicleFocusPin = null;
      if (selectedTripId !== info.activeTripId) {
        await selectTrip(info.activeTripId);
      }
      followCar = true;
      $("btnFollowCar").classList.add("active");
      centerLat = info.targetLat;
      centerLon = info.targetLon;
      zoom = Math.max(zoom, 15.8);
      renderMap();
      return;
    }
    stopPlayback();
    followCar = false;
    $("btnFollowCar").classList.remove("active");
    liveVehicleFocusPin = {
      lat: info.targetLat,
      lon: info.targetLon,
      label: info.locText || "已驻车"
    };
    centerLat = info.targetLat;
    centerLon = info.targetLon;
    zoom = Math.max(zoom, 16.0);
    $("mapToast").style.display = "none";
    renderMap();
  }
  $("statLocChip").addEventListener("click", focusLiveVehicleOnMap);

  // 地图鼠标拖拽与滚轮缩放（手动拖拽地图时自动解除镜头跟随，不抢夺用户视角）
  let dragging = false, lastMx = 0, lastMy = 0;
  canvas.addEventListener("pointerdown", function(ev) {
    dragging = true; lastMx = ev.clientX; lastMy = ev.clientY;
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener("pointermove", function(ev) {
    if (!dragging) return;
    const dx = ev.clientX - lastMx, dy = ev.clientY - lastMy;
    lastMx = ev.clientX; lastMy = ev.clientY;
    if (followCar && Math.hypot(dx, dy) > 2) {
      setFollowCar(false);
    }
    const ws = Math.pow(2, zoom);
    centerLon = bx2lon(lon2bx(centerLon) - dx / ws);
    centerLat = Math.max(-85, Math.min(85, by2lat(lat2by(centerLat) - dy / ws)));
    renderMap();
  });
  canvas.addEventListener("pointerup", () => { dragging = false; });
  canvas.addEventListener("pointercancel", () => { dragging = false; });

  canvas.addEventListener("wheel", function(ev) {
    ev.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = ev.clientX - rect.left - viewW * 0.5;
    const my = ev.clientY - rect.top - viewH * 0.5;
    const oldScale = Math.pow(2, zoom);
    const focusBx = lon2bx(centerLon) + mx / oldScale;
    const focusBy = lat2by(centerLat) + my / oldScale;
    const delta = ev.deltaY < 0 ? 0.45 : -0.45;
    zoom = Math.max(3.5, Math.min(18.0, zoom + delta));
    const newScale = Math.pow(2, zoom);
    centerLon = bx2lon(focusBx - mx / newScale);
    centerLat = Math.max(-85, Math.min(85, by2lat(focusBy - my / newScale)));
    renderMap();
  }, { passive: false });

  $("btnZoomIn").addEventListener("click", () => { zoom = Math.min(18, zoom + 0.8); renderMap(); });
  $("btnZoomOut").addEventListener("click", () => { zoom = Math.max(3.5, zoom - 0.8); renderMap(); });
  $("btnFit").addEventListener("click", () => {
    setFollowCar(false);
    if (overlayActive) fitOverlayBounds(); else fitBounds();
  });
  $("btnFollowCar").addEventListener("click", () => { setFollowCar(!followCar); });

  function updateMapThemeBtn() {
    $("btnMapTheme").textContent = mapDark ? "🌙" : "☀";
    // 卫星影像为真实色彩，深浅主题仅作用于普通路网底图；卫星模式下弱化主题按钮提示。
    $("btnMapTheme").style.opacity = mapSatellite ? "0.4" : "";
    $("btnMapTheme").title = mapSatellite ? "卫星底图下不切换深浅主题（切回普通地图后生效）" : "切换浅色/深色地图底图";
  }
  function updateMapSatBtn() {
    $("btnMapSat").classList.toggle("active", mapSatellite);
    $("btnMapSat").title = mapSatellite ? "切回普通地图底图" : "切换卫星地图底图";
    updateMapThemeBtn();
  }
  $("btnMapTheme").addEventListener("click", () => {
    mapDark = !mapDark;
    try { localStorage.setItem(THEME_KEY, mapDark ? "1" : "0"); } catch (_e) {}
    updateMapThemeBtn();
    renderMap();
  });
  $("btnMapSat").addEventListener("click", () => {
    mapSatellite = !mapSatellite;
    try { localStorage.setItem(SAT_KEY, mapSatellite ? "1" : "0"); } catch (_e) {}
    updateMapSatBtn();
    renderMap();
  });

  const LEGEND_STATE_KEY = "lp_map_legend_collapsed";
  function setMapLegendCollapsed(collapsed) {
    $("mapLegend").classList.toggle("collapsed", collapsed);
    $("mapLegendTab").style.display = collapsed ? "flex" : "none";
    try { localStorage.setItem(LEGEND_STATE_KEY, collapsed ? "1" : "0"); } catch (_e) {}
  }
  let legendCollapsed = false;
  try { legendCollapsed = localStorage.getItem(LEGEND_STATE_KEY) === "1"; } catch (_e) {}
  setMapLegendCollapsed(legendCollapsed);
  $("btnLegendCollapse").addEventListener("click", () => setMapLegendCollapsed(true));
  $("mapLegendTab").addEventListener("click", () => setMapLegendCollapsed(false));
  function syncLegendAboveDock() {
    const dock = $("playbackDock");
    const up = !!(dock && !dock.classList.contains("hidden"));
    $("mapLegend").classList.toggle("above-dock", up);
    $("mapLegendTab").classList.toggle("above-dock", up);
  }
  if ($("playbackDock") && typeof MutationObserver !== "undefined") {
    new MutationObserver(syncLegendAboveDock).observe($("playbackDock"), { attributes: true, attributeFilter: ["class"] });
  }
  syncLegendAboveDock();

  function lerpNullable(p0, p1, key, frac) {
    const v0 = (p0 && p0[key] != null && isFinite(Number(p0[key]))) ? Number(p0[key]) : null;
    const v1 = (p1 && p1[key] != null && isFinite(Number(p1[key]))) ? Number(p1[key]) : null;
    if (v0 != null && v1 != null) return v0 + (v1 - v0) * frac;
    return v0 != null ? v0 : v1;
  }

  function fmtHHMMSS(ms) {
    if (!ms) return "--:--";
    const d = new Date(ms);
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }

  // 回放控制
  function updatePlaybackHud() {
    if (!currentPoints.length) return;
    const maxI = Math.max(1, currentPoints.length - 1);
    const clamped = Math.max(0, Math.min(currentPoints.length - 1, progress));
    $("scrubRange").value = String(Math.round((clamped / maxI) * 1000));

    const t0 = currentPoints[0].ts_ms || 0;
    const tEnd = currentPoints[currentPoints.length - 1].ts_ms || t0;
    const i0 = Math.floor(clamped);
    const i1 = Math.min(currentPoints.length - 1, i0 + 1);
    const f = clamped - i0;
    const p0 = currentPoints[i0];
    const p1 = currentPoints[i1];
    const curTs = (p0.ts_ms || t0) + ((p1.ts_ms || t0) - (p0.ts_ms || t0)) * f;
    $("timeCur").textContent = fmtMMSS((curTs - t0) / 1000);
    $("timeTotal").textContent = fmtMMSS((tEnd - t0) / 1000);

    const isAtEnd = !currentTripIsLive && !playing && clamped >= currentPoints.length - 1;
    const spd0 = Number(p0.speed_kmh) || 0;
    const spd1 = Number(p1.speed_kmh) || 0;
    const spd = isAtEnd ? 0 : Math.round(spd0 + (spd1 - spd0) * f);
    $("liveSpd").textContent = spd + " km/h";
    const socVal = lerpNullable(p0, p1, "soc", f);
    const socFmt = fmtSoc(socVal);
    const soc = socFmt !== null ? (socFmt + "%") : "--%";
    $("liveSoc").textContent = soc;
    $("btnPlay").textContent = playing ? "⏸" : "▶";
    $("dtInlinePlayBtn").textContent = playing ? "暂停" : "回放";

    if (currentBatterySummary) {
      const liveV = lerpNullable(p0, p1, "voltage_v", f);
      const liveA = lerpNullable(p0, p1, "current_a", f);
      const liveP = (liveV != null && liveA != null) ? ((liveV * liveA) / 1000) : null;
      const liveBt = lerpNullable(p0, p1, "battery_temp_c", f);
      const liveCt = lerpNullable(p0, p1, "interior_temp_c", f);

      $("dtLiveVolt").textContent = liveV != null ? (liveV.toFixed(1) + " V") : "--";
      $("dtLiveCurr").textContent = liveA != null ? (liveA.toFixed(1) + " A") : "--";
      const pwrEl = $("dtLivePwr");
      if (liveP != null) {
        pwrEl.textContent = liveP.toFixed(1) + " kW";
        pwrEl.classList.toggle("regen", liveP < -0.2);
        $("livePwr").textContent = liveP.toFixed(1) + " kW";
      } else {
        pwrEl.textContent = "--";
        pwrEl.classList.remove("regen");
        $("livePwr").textContent = "-- kW";
      }
      $("dtLiveBatTemp").textContent = liveBt != null ? (liveBt.toFixed(1) + " °C") : "--";
      $("liveBatTemp").textContent = liveBt != null ? (liveBt.toFixed(1) + "°C") : "--°C";
      $("dtLiveCabinTemp").textContent = liveCt != null ? (liveCt.toFixed(1) + " °C") : "--";
      $("dtLiveClock").textContent = fmtHHMMSS(curTs);
      drawBatterySparkline();
    }
  }

  function stepPlayback(nowMs) {
    if (!playing) { rafId = 0; return; }
    const dt = lastFrameMs ? Math.min(0.06, Math.max(0, (nowMs - lastFrameMs) / 1000)) : 0.016;
    lastFrameMs = nowMs;
    const maxI = currentPoints.length - 1;
    progress = Math.min(maxI, progress + dt * basePtsPerSec * speedRate);

    const interp = interpolatePoint(progress);
    if (interp) {
      if (Math.hypot(interp.tx, interp.ty) > 1e-10) {
        const targetAngle = Math.atan2(interp.ty, interp.tx);
        if (!angleInitialized) {
          curAngle = targetAngle;
          angleInitialized = true;
        } else {
          curAngle += shortestAngleDiff(curAngle, targetAngle) * Math.min(1, dt * 16);
        }
      }
      if (followCar) {
        const targetLat = by2lat(interp.by);
        const targetLon = bx2lon(interp.bx);
        const lerpFactor = Math.min(1, dt * 6.5);
        centerLat += (targetLat - centerLat) * lerpFactor;
        centerLon += (targetLon - centerLon) * lerpFactor;
      }
    }

    updatePlaybackHud();
    renderMap();
    if (progress >= maxI) {
      playing = false; rafId = 0;
      updatePlaybackHud();
      renderMap();
      return;
    }
    rafId = requestAnimationFrame(stepPlayback);
  }

  function stopPlayback() {
    cancelLiveGlide();
    playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    updatePlaybackHud();
  }

  function togglePlayback() {
    if (currentPoints.length < 2) return;
    cancelLiveGlide();
    if (!playing && progress >= currentPoints.length - 1 - 0.01) {
      progress = 0;
      syncHeadingImmediate(0);
      if (followCar) {
        const interp0 = interpolatePoint(0);
        if (interp0) { centerLon = bx2lon(interp0.bx); centerLat = by2lat(interp0.by); }
      }
    }
    playing = !playing;
    if (playing) {
      lastFrameMs = 0;
      if (!rafId) rafId = requestAnimationFrame(stepPlayback);
    } else {
      stopPlayback();
      renderMap();
    }
    updatePlaybackHud();
  }

  $("btnPlay").addEventListener("click", togglePlayback);
  $("dtInlinePlayBtn").addEventListener("click", togglePlayback);

  function applyManualScrub(nextProg) {
    cancelLiveGlide();
    playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    progress = nextProg;
    syncHeadingImmediate(progress);
    if (followCar) {
      const interp = interpolatePoint(progress);
      if (interp) { centerLon = bx2lon(interp.bx); centerLat = by2lat(interp.by); }
    }
    updatePlaybackHud();
    renderMap();
  }

  (function bindSparklineScrub() {
    const sc = $("dtSparkCanvas");
    if (!sc) return;
    let scrubbing = false;
    function scrubAt(clientX) {
      if (currentPoints.length < 2) return;
      const rect = sc.getBoundingClientRect();
      if (rect.width <= 6) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left - 3) / Math.max(1, rect.width - 6)));
      applyManualScrub(frac * (currentPoints.length - 1));
    }
    sc.addEventListener("pointerdown", function(ev) {
      scrubbing = true;
      sc.setPointerCapture(ev.pointerId);
      scrubAt(ev.clientX);
    });
    sc.addEventListener("pointermove", function(ev) {
      if (!scrubbing) return;
      scrubAt(ev.clientX);
    });
    sc.addEventListener("pointerup", () => { scrubbing = false; });
    sc.addEventListener("pointercancel", () => { scrubbing = false; });
  })();

  $("scrubRange").addEventListener("input", function(ev) {
    if (currentPoints.length < 2) return;
    const frac = Number(ev.target.value) / 1000;
    applyManualScrub(frac * (currentPoints.length - 1));
  });

  $("speedPills").addEventListener("click", function(ev) {
    const btn = ev.target.closest(".spd-pill");
    if (!btn) return;
    speedRate = Number(btn.getAttribute("data-rate")) || 30;
    document.querySelectorAll(".spd-pill").forEach(b => b.classList.toggle("active", b === btn));
  });

  // ==================== 弹窗：充电记录 / 驻车健康 / 运维管理 ====================
  document.querySelectorAll("[data-close]").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-close");
      if (id === "overlayModal") closeOverlayModal();
      else $(id).classList.remove("open");
    });
  });
  document.querySelectorAll(".modal-backdrop").forEach(bd => {
    bd.addEventListener("click", (ev) => {
      if (ev.target === bd) {
        if (bd.id === "overlayModal") closeOverlayModal();
        else bd.classList.remove("open");
        if (bd.id === "officialStatsModal") $("officialStatsFrame").src = "about:blank";
      }
    });
  });

  const chargeOpenIds = new Set();
  const chargeCollapsedMonths = new Set();
  const healthCollapsedGroups = new Set();
  const chargeTrackOn = { power: true, temp: true, cltc: true };
  let chargeLedgerCache = null;
  let chargeAcPricing = null;

  const chargeFmtDur = (mins) => {
    if (mins == null || mins === "" || !isFinite(Number(mins))) return "—";
    const m = Math.max(0, Math.round(Number(mins)));
    if (!m) return "—";
    const h = Math.floor(m / 60), mm = m % 60;
    return (h ? h + "小时" : "") + (mm ? mm + "分" : "");
  };
  const chargeNumTxt = (v, digits, unit) => (v == null || v === "" || !isFinite(Number(v))) ? "—" : Number(v).toFixed(digits == null ? 1 : digits) + (unit || "");
  const chargeOdoTxt = (v) => (v == null || v === "" || !isFinite(Number(v))) ? "--" : Number(v).toFixed(1);
  const chargeHhmmMin = (s) => { const a = String(s || "00:00").split(":"); return Number(a[0] || 0) * 60 + Number(a[1] || 0); };
  const chargeLocalHHMM = (ms) => { const d = new Date(ms + 8 * 3600000); return pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes()); };
  const chargePriceAt = (pricing, ms) => {
    const periods = (pricing && Array.isArray(pricing.periods)) ? pricing.periods : [];
    const d = new Date(ms + 8 * 3600000);
    const mm = d.getUTCHours() * 60 + d.getUTCMinutes();
    for (const p of periods) {
      const s = chargeHhmmMin(p.start), e = chargeHhmmMin(p.end);
      if (e > s ? (mm >= s && mm < e) : (mm >= s || mm < e)) return Number(p.price);
    }
    return null;
  };
  // 高功率占比：按时间排序充电过程点，只累计相邻两点功率都达到峰值 98% 及以上的时间段；
  // 异常间隔（>15 分钟）不计入总时长，未形成平台的片段计入总时长但不计入高功率平台时长。
  const calcHighPowerRatio = (slices) => {
    if (!Array.isArray(slices) || slices.length < 2) return null;
    const pts = slices.map(x => {
      const s = Number(x.s), e = Number(x.e), kwh = Number(x.kwh);
      const dtH = (e - s) / 3_600_000;
      return { s, e, p: dtH > 0 ? kwh / dtH : 0 };
    }).filter(x => Number.isFinite(x.s) && Number.isFinite(x.e) && x.e > x.s && Number.isFinite(x.p))
      .sort((a, b) => a.s - b.s);
    if (pts.length < 2) return null;
    const peak = Math.max(...pts.map(x => x.p));
    if (peak <= 0) return null;
    const gate = peak * 0.98;
    let highMs = 0, totalMs = 0;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1], cur = pts[i];
      if (cur.s - prev.e > 15 * 60_000) continue;
      const span = cur.e - cur.s;
      totalMs += span;
      if (prev.p >= gate && cur.p >= gate) highMs += span;
    }
    return totalMs > 0 ? (highMs / totalMs * 100) : null;
  };

  function drawChargeCurve(key, c, e, pricing) {
    const holder = document.querySelector('[data-curve="' + key + '"]');
    if (!holder) return;
    const pts = (Array.isArray(c.energy_slices) ? c.energy_slices : []).map(x => {
      const s = Number(x.s), en = Number(x.e), kwh = Number(x.kwh);
      const dtH = (en - s) / 3_600_000;
      return { s, e: en, kwh, kw: dtH > 0 ? kwh / dtH : 0 };
    }).filter(x => Number.isFinite(x.s) && Number.isFinite(x.e) && x.e > x.s && Number.isFinite(x.kw))
      .sort((a, b) => a.s - b.s);
    const rawTemp = Array.isArray(e.temp_samples) ? e.temp_samples : (Array.isArray(e.battery_temp_curve) ? e.battery_temp_curve : []);
    const tempPts = rawTemp.map(x => ({ t: Number(x.t), v: Number(x.v) })).filter(x => Number.isFinite(x.t) && Number.isFinite(x.v)).sort((a, b) => a.t - b.t);
    const rawCltc = Array.isArray(e.range_samples) ? e.range_samples : (Array.isArray(e.cltc_samples) ? e.cltc_samples : []);
    let cltcPts = rawCltc.map(x => ({ t: Number(x.t), v: Number(x.v) })).filter(x => Number.isFinite(x.t) && Number.isFinite(x.v)).sort((a, b) => a.t - b.t);
    const dynStart = e.dynamic_range_start_km != null ? Number(e.dynamic_range_start_km) : (e.cltc_start_km != null ? Number(e.cltc_start_km) : null);
    const dynEnd = e.dynamic_range_end_km != null ? Number(e.dynamic_range_end_km) : (e.cltc_end_km != null ? Number(e.cltc_end_km) : null);
    if (!cltcPts.length && pts.length && dynStart != null && dynEnd != null) {
      const tot = pts.reduce((a, p) => a + p.kwh, 0);
      let cum = 0;
      cltcPts = pts.map(p => {
        cum += p.kwh;
        return { t: p.s, v: dynStart + (tot > 0 ? cum / tot : 0) * (dynEnd - dynStart) };
      });
    }
    if (!pts.length && !tempPts.length && !cltcPts.length) {
      holder.innerHTML = '<div class="charge-empty-curve"><b>该次充电无逐点采样曲线，合并图留空</b><small>无分时功率采样、电池温度采样与动态续航逐点记录；云端采集到数据后将在此展示功率 / 电池温度 / 动态续航合并曲线。</small></div>';
      return;
    }
    const svgId = 'charge-svg-' + key, tipId = 'charge-tip-' + key;
    holder.innerHTML = '<div class="charge-curve-box"><svg id="' + svgId + '" viewBox="0 0 1000 250" role="img" aria-label="充电功率、电池温度、动态续航合并曲线"></svg><div class="charge-curve-tip" id="' + tipId + '"></div></div>'
      + '<div class="charge-curve-legend">'
      + '<span data-track="power" style="cursor:pointer"><i style="background:#00c853"></i>功率 (kW)</span>'
      + '<span data-track="temp" style="cursor:pointer"><i style="background:#f59e0b"></i>电池温 (℃)</span>'
      + '<span data-track="cltc" style="cursor:pointer"><i style="background:#38bdf8"></i>动态续航 (km)</span>'
      + '<span><i style="background:rgba(245,158,11,.35)"></i>峰电价时段</span>'
      + '<span><i style="background:rgba(0,200,83,.22)"></i>高功率平台（相邻两点均 ≥ 峰值 98%）</span>'
      + '<span style="margin-left:auto;opacity:.8">点击图例开关曲线 · 悬停三轨联动</span></div>';
    const svg = document.getElementById(svgId), tip = document.getElementById(tipId);
    // 三条曲线合并在同一共享绘图区：各自按自身量纲归一化到 P0~P1，横轴共用充电时间
    const W = 1000, L = 52, R = 24, P0 = 24, P1 = 196, T0 = P0, T1 = P1, C0 = P0, C1 = P1;
    const allT = [...pts.map(p => p.s), ...pts.map(p => p.e), ...tempPts.map(p => p.t), ...cltcPts.map(p => p.t)];
    const tMin = Math.min(...allT), tMax = Math.max(...allT);
    const xT = t => L + (W - L - R) * ((t - tMin) / Math.max(1, tMax - tMin));
    const peakKw = pts.length ? Math.max(...pts.map(p => p.kw)) : 0;
    const gateKw = peakKw * 0.98;
    const pMax = peakKw > 0 ? peakKw * 1.12 : 10;
    const yP = v => P0 + (P1 - P0) * (1 - v / pMax);
    const tv = tempPts.map(p => p.v), cv = cltcPts.map(p => p.v);
    const tLo = tv.length ? Math.floor(Math.min(...tv) / 5) * 5 - 2 : 15;
    const tHi = tv.length ? Math.ceil(Math.max(...tv) / 5) * 5 + 2 : 40;
    const yT = v => T0 + (T1 - T0) * (1 - (v - tLo) / Math.max(1, tHi - tLo));
    const cLo = cv.length ? Math.floor(Math.min(...cv) / 50) * 50 : 0;
    const cHi = cv.length ? Math.ceil(Math.max(...cv) / 50) * 50 : 100;
    const yC = v => C0 + (C1 - C0) * (1 - (v - cLo) / Math.max(1, cHi - cLo));
    const periodPrices = (pricing && Array.isArray(pricing.periods)) ? pricing.periods.map(p => Number(p.price)) : [];
    const meanPrice = periodPrices.length ? periodPrices.reduce((a, b) => a + b, 0) / periodPrices.length : 0;
    let out = '';
    out += '<rect x="' + L + '" y="' + P0 + '" width="' + (W - L - R) + '" height="' + (C1 - P0) + '" fill="rgba(255,255,255,.02)"/>';
    // 峰电价时段底色贯穿合并绘图区
    if (meanPrice > 0) for (const p of pts) {
      const pr = chargePriceAt(pricing, p.s);
      if (pr != null && pr > meanPrice) out += '<rect x="' + xT(p.s) + '" y="' + P0 + '" width="' + Math.max(1, xT(p.e) - xT(p.s)) + '" height="' + (C1 - P0) + '" fill="rgba(245,158,11,.10)"/>';
    }
    // 高功率平台浅色高亮
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1], cur = pts[i];
      if (cur.s - prev.e > 15 * 60_000) continue;
      if (prev.kw >= gateKw && cur.kw >= gateKw && gateKw > 0)
        out += '<rect x="' + xT(prev.s) + '" y="' + P0 + '" width="' + Math.max(1, xT(cur.e) - xT(prev.s)) + '" height="' + (C1 - P0) + '" fill="rgba(0,200,83,.11)"/>';
    }
    // 共享区仅绘制功率主刻度（kW），温度与动态续航以各自颜色叠加并按悬停显示精确值
    for (let v = 0; v <= pMax; v += Math.max(1, Math.round(pMax / 4)))
      out += '<line x1="' + L + '" y1="' + yP(v) + '" x2="' + (W - R) + '" y2="' + yP(v) + '" stroke="rgba(255,255,255,.06)"/><text x="' + (L - 8) + '" y="' + (yP(v) + 4) + '" fill="#6c7885" font-size="10.5" text-anchor="end">' + v.toFixed(0) + '</text>';
    if (gateKw > 0) out += '<line x1="' + L + '" y1="' + yP(gateKw) + '" x2="' + (W - R) + '" y2="' + yP(gateKw) + '" stroke="#38bdf8" stroke-dasharray="5 4" stroke-width="1.1" opacity=".55"/><text x="' + (W - R - 4) + '" y="' + (yP(gateKw) - 5) + '" fill="#38bdf8" font-size="10" text-anchor="end">峰值 98% = ' + gateKw.toFixed(2) + ' kW</text>';
    out += '<g id="ctrk-temp-' + key + '" style="display:' + (chargeTrackOn.temp ? '' : 'none') + '">';
    if (tempPts.length > 1) out += '<polyline fill="none" stroke="#f59e0b" stroke-width="2" stroke-linejoin="round" opacity=".9" points="' + tempPts.map(p => xT(p.t) + ',' + yT(p.v)).join(' ') + '"/>';
    out += '</g>';
    out += '<g id="ctrk-cltc-' + key + '" style="display:' + (chargeTrackOn.cltc ? '' : 'none') + '">';
    if (cltcPts.length > 1) out += '<polyline fill="none" stroke="#38bdf8" stroke-width="2" stroke-linejoin="round" opacity=".95" points="' + cltcPts.map(p => xT(p.t) + ',' + yC(p.v)).join(' ') + '"/>';
    out += '</g>';
    out += '<g id="ctrk-power-' + key + '" style="display:' + (chargeTrackOn.power ? '' : 'none') + '">';
    if (pts.length > 1) out += '<polyline fill="none" stroke="#00c853" stroke-width="2.4" stroke-linejoin="round" points="' + pts.map(p => xT(p.s) + ',' + yP(p.kw)).join(' ') + '"/>';
    else out += '<text x="' + (L + 10) + '" y="' + ((P0 + P1) / 2) + '" fill="#6c7885" font-size="11">无功率采样</text>';
    out += '</g>';
    const ticks = [0, 0.25, 0.5, 0.75, 1];
    ticks.forEach(f => { const t = tMin + f * (tMax - tMin); out += '<text x="' + xT(t) + '" y="' + (C1 + 22) + '" fill="#9aa6b2" font-size="11" text-anchor="middle">' + chargeLocalHHMM(t) + '</text>'; });
    out += '<line id="chover-' + key + '" x1="0" y1="' + P0 + '" x2="0" y2="' + C1 + '" stroke="rgba(255,255,255,.45)" stroke-dasharray="3 3" style="display:none"/>';
    ['power', 'temp', 'cltc'].forEach(k => out += '<circle id="cdot-' + k + '-' + key + '" r="4" stroke="#0f1318" stroke-width="1.5" style="display:none"/>');
    svg.innerHTML = out;
    const hover = document.getElementById('chover-' + key);
    const nearest = (arr, t, tk, vk) => {
      if (!arr.length) return null;
      let best = arr[0];
      for (const p of arr) if (Math.abs(p[tk] - t) < Math.abs(best[tk] - t)) best = p;
      return best;
    };
    svg.onmousemove = ev => {
      const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * W;
      const t = tMin + Math.max(0, Math.min(1, (px - L) / (W - L - R))) * (tMax - tMin);
      const cx = xT(t);
      hover.setAttribute('x1', cx); hover.setAttribute('x2', cx); hover.style.display = '';
      const pPt = pts.length ? nearest(pts, t, 's', 'kw') : null;
      const tPt = nearest(tempPts, t, 't', 'v');
      const cPt = nearest(cltcPts, t, 't', 'v');
      const dots = { power: pPt ? [xT(pPt.s), yP(pPt.kw), '#00c853'] : null, temp: tPt ? [xT(tPt.t), yT(tPt.v), '#f59e0b'] : null, cltc: cPt ? [xT(cPt.t), yC(cPt.v), '#38bdf8'] : null };
      Object.keys(dots).forEach(k => {
        const dot = document.getElementById('cdot-' + k + '-' + key), trk = document.getElementById('ctrk-' + k + '-' + key);
        if (!dots[k] || trk.style.display === 'none') { dot.style.display = 'none'; return; }
        dot.setAttribute('cx', dots[k][0]); dot.setAttribute('cy', dots[k][1]); dot.setAttribute('fill', dots[k][2]); dot.style.display = '';
      });
      const pr = chargePriceAt(pricing, t);
      tip.style.display = 'block';
      tip.style.left = Math.min(r.width - 225, cx / W * r.width + 12) + 'px';
      tip.style.top = '22px';
      tip.innerHTML = '<b>' + chargeLocalHHMM(t) + '</b>' + (pr != null ? ' · ' + pr.toFixed(2) + ' 元/kWh' : '')
        + (pPt ? '<br>功率 <b style="color:#00c853">' + pPt.kw.toFixed(2) + ' kW</b> · 5 分钟 ' + (pPt.kwh || 0).toFixed(3) + ' kWh' : '')
        + (tPt ? '<br>电池温度 <b style="color:#f59e0b">' + tPt.v.toFixed(1) + ' ℃</b>' : '')
        + (cPt ? '<br>动态续航 <b style="color:#38bdf8">' + cPt.v.toFixed(0) + ' km</b>' : '');
    };
    svg.onmouseleave = () => { tip.style.display = 'none'; hover.style.display = 'none'; ['power', 'temp', 'cltc'].forEach(k => document.getElementById('cdot-' + k + '-' + key).style.display = 'none'); };
    holder.querySelector('.charge-curve-legend').addEventListener('click', ev => {
      const tg = ev.target.closest('[data-track]'); if (!tg) return;
      const k = tg.dataset.track, trk = document.getElementById('ctrk-' + k + '-' + key);
      const on = trk.style.display !== 'none';
      trk.style.display = on ? 'none' : '';
      chargeTrackOn[k] = !on;
      tg.style.opacity = on ? '.4' : '1';
      if (on) document.getElementById('cdot-' + k + '-' + key).style.display = 'none';
    });
  }

  async function refreshChargeLedger() {
    const ch = await apiFetch("./api/charge-ledger?limit=200");
    chargeData = ch;
    chargeAcPricing = (ch && ch.ac_pricing) ? ch.ac_pricing : null;
    const cycles = (ch && Array.isArray(ch.cycles)) ? ch.cycles : [];
    if (!cycles.length) {
      $("chargeModalBody").innerHTML = '<div class="empty-hint">暂无充电记录（插枪充电或由手机 App 同步后自动展示）</div>';
      return;
    }
    const pricing = chargeAcPricing || {
      mode: "peak", peak: 0.62, valley: 0.32, valley_start: "23:00", valley_end: "07:00",
      periods: [{ start: "07:00", end: "23:00", price: 0.62 }, { start: "23:00", end: "07:00", price: 0.32 }]
    };
    // 月份归属按充电开始日期（start_time_ms，UTC+8），跨月充电只归入开始月份
    const chargeMonthKey = (ms) => { const d = new Date(Number(ms || 0) + 8 * 3600000); return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1); };
    const chargeMonthLabel = (key) => key.slice(0, 4) + "年" + Number(key.slice(5)) + "月";
    const monthGroups = new Map();
    for (const c of cycles) {
      const key = chargeMonthKey(c.start_time_ms);
      if (!monthGroups.has(key)) monthGroups.set(key, []);
      monthGroups.get(key).push(c);
    }
    const rows = [...monthGroups].map(([monthKey, group]) => {
      const kwh = group.reduce((s, c) => s + Number(c.energy_kwh || 0), 0);
      const cost = group.reduce((s, c) => s + ((c.ext && c.ext.cost_cny != null && isFinite(Number(c.ext.cost_cny))) ? Number(c.ext.cost_cny) : 0), 0);
      const monthCollapsed = chargeCollapsedMonths.has(monthKey);
      const head = '<tr class="charge-month-row" data-month="' + escHtml(monthKey) + '"><td colspan="11"><div class="charge-month-inner">'
        + '<span class="charge-month-caret' + (monthCollapsed ? '' : ' open') + '">▸</span>'
        + '<span class="charge-month-title">' + chargeMonthLabel(monthKey) + '</span>'
        + '<span class="tag-slow">' + group.length + ' 次</span>'
        + '<span class="charge-month-sum">充入 ' + kwh.toFixed(1) + ' kWh · 费用 ¥' + cost.toFixed(2) + '</span></div></td></tr>';
      return head + group.map(c => {
      const fast = !!c.is_fast_charge;
      const ref = c.start_time_ms;
      const key = String(ref);
      const isOpen = chargeOpenIds.has(ref);
      const e = (c.ext && typeof c.ext === "object") ? c.ext : {};
      const socTxt = fmtChargeSocSpan(c.start_soc, c.end_soc);
      const durMin = e.duration_min != null ? Number(e.duration_min)
        : (c.end_time_ms > c.start_time_ms ? (c.end_time_ms - c.start_time_ms) / 60000 : null);
      // 充后行驶 = 本次充电结束里程 → 下一次充电开始里程之差，归属到前一次充电
      let driven = "—";
      if (e.driven_after_km != null && Number.isFinite(Number(e.driven_after_km))) {
        driven = Number(e.driven_after_km).toFixed(1) + " km";
      } else if (c.is_in_progress) {
        driven = "充电中";
      }
      const cltcGain = e.cltc_gain_km != null ? e.cltc_gain_km
        : (e.dynamic_range_gain_km != null ? e.dynamic_range_gain_km
          : (e.cltc_start_km != null && e.cltc_end_km != null ? Number(e.cltc_end_km) - Number(e.cltc_start_km) : null));
      const highRatio = e.high_power_ratio_pct != null ? Number(e.high_power_ratio_pct) : calcHighPowerRatio(c.energy_slices);
      const manual = e.price_source === "manual" && e.manual_price_cny != null;
      const priceTxt = e.cost_cny != null
        ? '<span class="charge-price-b">' + Number(e.cost_cny).toFixed(2) + ' 元</span>' + (manual ? '<span class="charge-manual-tag">手填</span>' : '')
        : '<span class="charge-price-unset">待填电价</span>';
      const unitPrice = manual ? Number(e.manual_price_cny) : (!fast && e.auto_price_cny != null ? Number(e.auto_price_cny) : null);
      const fields = [];
      const addF = (label, val) => { if (val != null && val !== "" && val !== "—") fields.push("<span>" + label + " <b>" + escHtml(String(val)) + "</b></span>"); };
      const dStart = e.dynamic_range_start_km != null ? Number(e.dynamic_range_start_km)
        : (Array.isArray(e.range_samples) && e.range_samples.length ? Number(e.range_samples[0].v) : null);
      const dEnd = e.dynamic_range_end_km != null ? Number(e.dynamic_range_end_km)
        : (Array.isArray(e.range_samples) && e.range_samples.length ? Number(e.range_samples[e.range_samples.length - 1].v) : null);
      addF("动态续航", dStart != null && dEnd != null ? dStart.toFixed(0) + " → " + dEnd.toFixed(0) + " km" : null);
      addF("CLTC 续航", e.cltc_start_km != null && e.cltc_end_km != null ? Number(e.cltc_start_km).toFixed(0) + " → " + Number(e.cltc_end_km).toFixed(0) + " km" : null);
      addF("补能速度", chargeNumTxt(e.replenish_speed_kmh, 1, " km/h"));
      addF("电网取电量", e.grid_energy_kwh != null
        ? Number(e.grid_energy_kwh).toFixed(2) + " kWh" + (e.charge_efficiency_pct != null ? "（效率 " + Number(e.charge_efficiency_pct).toFixed(1) + "%）" : "")
        : null);
      addF("每公里成本", e.cost_per_km_cny != null ? Number(e.cost_per_km_cny).toFixed(3) + " 元/km" : null);
      addF("最高/最低/平均功率", (e.max_power_kw != null || e.min_power_kw != null || e.avg_power_kw != null)
        ? [chargeNumTxt(e.max_power_kw, 1, ""), chargeNumTxt(e.min_power_kw, 1, ""), chargeNumTxt(e.avg_power_kw, 1, "")].join(" / ") + " kW" : null);
      addF("最长功率持续", e.longest_power_min != null ? chargeFmtDur(e.longest_power_min) : null);
      addF("高功率占比", highRatio != null ? chargeNumTxt(highRatio, 1, "%") : "—");
      addF("采样比率", e.sample_ratio_pct != null
        ? Number(e.sample_ratio_pct).toFixed(1) + "% (" + (e.sample_count || 0) + "/" + (e.expected_sample_count || 0) + ")"
        : null);
      addF("上次/本次总里程", (e.prev_odometer_km != null || e.current_odometer_km != null)
        ? chargeOdoTxt(e.prev_odometer_km) + " → " + chargeOdoTxt(e.current_odometer_km) + " km" : null);
      const locText = e.location_text || (e.start_lat != null && e.start_lon != null
        ? Number(e.start_lon).toFixed(5) + "," + Number(e.start_lat).toFixed(5) : null);
      addF("充电地点", locText);
      addF("SOH 估算", e.soh_pct != null
        ? chargeNumTxt(e.soh_pct, 1, "%")
          + '（' + (e.soh_samples || 1) + ' 次有效充电加权均值，标称 ' + (e.soh_nominal_kwh || 53) + ' kWh'
          + (e.soh_single_pct != null && Math.abs(Number(e.soh_single_pct) - Number(e.soh_pct)) >= 0.05
            ? '，本次单次 ' + Number(e.soh_single_pct).toFixed(1) + '%' : '') + '）'
        : null);
      const crossMonth = chargeMonthKey(c.start_time_ms) !== chargeMonthKey(Math.max(Number(c.start_time_ms) || 0, Number(c.end_time_ms) || 0))
        ? '<span class="charge-cross-month">跨月</span>' : '';
      const summary = '<tr class="charge-summary' + (isOpen ? ' open' : '') + '" data-ref="' + ref + '" data-month="' + escHtml(monthKey) + '"' + (monthCollapsed ? ' style="display:none"' : '') + '>'
        + '<td><span class="charge-caret">▸</span></td>'
        + '<td class="charge-time-cell">' + escHtml(fmtDateTimeFull(c.start_time_ms) + "~" + fmtDateTimeFull(c.end_time_ms)) + crossMonth + '</td>'
        + '<td>' + escHtml(chargeFmtDur(durMin)) + '</td>'
        + '<td><span class="' + (fast ? 'tag-fast' : 'tag-slow') + '">' + (fast ? '直流快充' : '交流慢充') + '</span></td>'
        + '<td><b>' + Number(c.energy_kwh || 0).toFixed(2) + ' kWh</b></td>'
        + '<td>' + socTxt + '</td>'
        + '<td>' + escHtml(driven) + '</td>'
        + '<td>' + priceTxt + '</td>'
        + '<td>' + (cltcGain != null ? "+" + Number(cltcGain).toFixed(0) + " km" : "—") + '</td>'
        + '<td>' + (e.dynamic_range_gain_km != null ? "+" + Number(e.dynamic_range_gain_km).toFixed(0) + " km" : "—") + '</td>'
        + '<td title="按充入电量 ÷ ΔSOC ÷ 标称容量估算，多次有效充电取加权均值">' + (e.soh_pct != null ? chargeNumTxt(e.soh_pct, 1, "%") : '—') + '</td></tr>';
      const detail = '<tr class="charge-detail-row" data-detail="' + ref + '" data-month="' + escHtml(monthKey) + '"' + ((isOpen && !monthCollapsed) ? '' : ' style="display:none"') + '><td colspan="11">'
        + '<div class="charge-detail-inner">'
        + '<div class="charge-detail-head"><b>' + escHtml(fmtDateTimeFull(c.start_time_ms) + "~" + fmtDateTimeFull(c.end_time_ms)) + '</b>'
        + '<span style="color:var(--text-sub);font-size:11.5px">再次点击上方简要行可收起</span></div>'
        + '<div class="charge-bill-bar" data-bill="' + ref + '">'
        + '<label>本次充电电价</label>'
        + '<input type="number" step="0.01" min="0" max="15" placeholder="输入单价" value="' + (unitPrice != null ? unitPrice : '') + '">'
        + '<span style="color:var(--text-sub)">元/kWh</span>'
        + '<button class="charge-mini-btn" type="button" data-act="apply">应用并计算费用</button>'
        + (fast ? '' : '<button class="charge-mini-btn ghost" type="button" data-act="auto">恢复按电价设置计算</button>')
        + '<span class="charge-bill-result">费用 <b>' + (e.cost_cny != null ? Number(e.cost_cny).toFixed(2) + ' 元' : '待计算') + '</b></span>'
        + '<div class="charge-bill-hint">' + (fast
            ? '直流快充不设全局电价：各充电站电费不同，请填写本次站点实际电价，系统按「' + Number(c.energy_kwh || 0).toFixed(2) + ' kWh × 单价」计算费用。'
            : '交流慢充默认按电价设置的分时均价计算' + (e.auto_price_cny != null ? '（' + Number(e.auto_price_cny).toFixed(3) + ' 元/kWh）' : '') + '；也可手填本次实际电价覆盖。') + '</div></div>'
        + '<div data-curve="' + key + '"></div>'
        + (fields.length ? '<div class="charge-detail-fields">' + fields.join('') + '</div>' : '')
        + '</div></td></tr>';
      return summary + detail;
      }).join("");
    }).join("");
    $("chargeModalBody").innerHTML =
      '<table class="data-table"><thead><tr><th style="width:26px"></th><th>充电时间</th><th>时长</th><th>类型</th><th>充入电量</th><th>SOC 变化</th><th>充后行驶</th><th>充电价格</th><th>CLTC 增量</th><th>动态续航增程</th><th>SOH 估算</th></tr></thead><tbody>' +
      rows + '</tbody></table>';
    cycles.forEach(c => drawChargeCurve(String(c.start_time_ms), c, (c.ext && typeof c.ext === "object") ? c.ext : {}, pricing));
    if (selectedTripId) {
      const cur = allTrips.find(t => t.id === selectedTripId);
      if (cur) renderDetailCard(cur);
    }
  }

  $("btnChargeModal").addEventListener("click", async function() {
    $("chargeModal").classList.add("open");
    $("chargeModalBody").textContent = "正在读取充电账本...";
    try {
      await refreshChargeLedger();
    } catch (err) {
      $("chargeModalBody").textContent = "读取失败：" + err.message;
    }
  });

  $("chargeModalBody").addEventListener("click", async function(ev) {
    const monthRow = ev.target.closest("tr.charge-month-row[data-month]");
    if (monthRow) {
      const monthKey = monthRow.dataset.month;
      const willCollapse = !chargeCollapsedMonths.has(monthKey);
      if (willCollapse) chargeCollapsedMonths.add(monthKey); else chargeCollapsedMonths.delete(monthKey);
      const caret = monthRow.querySelector(".charge-month-caret");
      if (caret) caret.classList.toggle("open", !willCollapse);
      document.querySelectorAll('#chargeModalBody tr[data-month="' + monthKey + '"]').forEach(tr => {
        if (tr === monthRow) return;
        if (tr.classList.contains("charge-detail-row")) {
          const ref = Number(tr.dataset.detail);
          tr.style.display = (!willCollapse && chargeOpenIds.has(ref)) ? "table-row" : "none";
        } else {
          tr.style.display = willCollapse ? "none" : "";
        }
      });
      return;
    }
    const bar = ev.target.closest("[data-bill]");
    if (bar) {
      const act = ev.target.dataset.act;
      if (!act) return;
      const ref = Number(bar.dataset.bill);
      const input = bar.querySelector('input[type=number]');
      let manualPrice = null;
      if (act === "apply") {
        if (input.value === "" || !isFinite(Number(input.value)) || Number(input.value) < 0) {
          alert("请输入有效的非负电价（元/kWh）"); return;
        }
        manualPrice = Number(input.value);
      }
      try {
        $("chargeModalBody").textContent = "正在保存电价并重算费用...";
        await apiFetch("./api/charge-ledger/" + ref + "/price", { method: "PUT", json: { manual_price: manualPrice } });
        await refreshChargeLedger();
      } catch (err) {
        $("chargeModalBody").textContent = "保存电价失败：" + err.message;
      }
      return;
    }
    const row = ev.target.closest("tr.charge-summary");
    if (!row) return;
    const ref = Number(row.dataset.ref);
    const detail = document.querySelector('tr.charge-detail-row[data-detail="' + ref + '"]');
    const open = !chargeOpenIds.has(ref);
    if (open) chargeOpenIds.add(ref); else chargeOpenIds.delete(ref);
    row.classList.toggle("open", open);
    if (detail) detail.style.display = open ? "table-row" : "none";
  });

  // 交流慢充电价设置页（无直流配置、无导入/恢复默认按钮）
  const acDefaultPricing = {
    mode: "peak", peak: 0.62, valley: 0.32, valley_start: "23:00", valley_end: "07:00",
    periods: [{ start: "07:00", end: "23:00", price: 0.62 }, { start: "23:00", end: "07:00", price: 0.32 }]
  };
  let acPricingState = null, acPricingMode = "peak", acPeriods = [];

  const acPeriodLen = p => (chargeHhmmMin(p.end) - chargeHhmmMin(p.start) + 1440) % 1440 || 1440;
  function acValidPeriods(rows) {
    if (!Array.isArray(rows) || rows.length < 2) return false;
    const sorted = [...rows].sort((a, b) => chargeHhmmMin(a.start) - chargeHhmmMin(b.start));
    return sorted.every((p, i) => /^\d{2}:\d{2}$/.test(p.start) && /^\d{2}:\d{2}$/.test(p.end)
      && p.start !== p.end && Number.isFinite(Number(p.price)) && Number(p.price) >= 0
      && p.end === sorted[(i + 1) % sorted.length].start)
      && sorted.reduce((n, p) => n + acPeriodLen(p), 0) === 1440;
  }
  function acCurrentPeriods() {
    if (acPricingMode === "periods") return acPeriods;
    return [
      { start: document.getElementById("acValleyEnd").value, end: document.getElementById("acValleyStart").value, price: Number(document.getElementById("acPeakPrice").value) },
      { start: document.getElementById("acValleyStart").value, end: document.getElementById("acValleyEnd").value, price: Number(document.getElementById("acValleyPrice").value) }
    ];
  }
  function acRenderPeriods() {
    const box = document.getElementById("acPeriodRows");
    box.innerHTML = acPeriods.map((p, i) => '<div class="pricing-period">'
      + '<span style="width:56px">时段 ' + (i + 1) + '</span>'
      + '<input type="time" data-i="' + i + '" data-f="start" value="' + escHtml(p.start) + '"><span>~</span>'
      + '<input type="time" data-i="' + i + '" data-f="end" value="' + escHtml(p.end) + '"><span>单价</span>'
      + '<input type="number" step="0.01" data-i="' + i + '" data-f="price" value="' + escHtml(p.price) + '"><span>元/kWh</span>'
      + (acPeriods.length > 2 ? '<button class="pricing-del" type="button" data-del="' + i + '">×</button>' : '')
      + '</div>').join('');
  }
  function acValidate() {
    const rows = acCurrentPeriods();
    const msg = !rows.every(p => Number.isFinite(Number(p.price)) && Number(p.price) >= 0) ? "单价须为非负数"
      : !acValidPeriods(rows) ? "时段须 24 小时连续覆盖且互不重叠" : "";
    document.getElementById("acPricingErr").textContent = msg;
    return !msg;
  }
  function renderAcPricingModal() {
    const p = acPricingState || acDefaultPricing;
    acPricingMode = p.mode === "periods" ? "periods" : "peak";
    acPeriods = JSON.parse(JSON.stringify(p.periods && p.periods.length >= 2 ? p.periods : acDefaultPricing.periods));
    document.getElementById("acPeakPrice").value = p.peak != null ? p.peak : acDefaultPricing.peak;
    document.getElementById("acValleyPrice").value = p.valley != null ? p.valley : acDefaultPricing.valley;
    document.getElementById("acValleyStart").value = p.valley_start || acDefaultPricing.valley_start;
    document.getElementById("acValleyEnd").value = p.valley_end || acDefaultPricing.valley_end;
    document.querySelectorAll("#acModeSeg button").forEach(b => b.classList.toggle("on", b.dataset.mode === acPricingMode));
    document.getElementById("acPeakEditor").style.display = acPricingMode === "peak" ? "block" : "none";
    document.getElementById("acPeriodEditor").style.display = acPricingMode === "periods" ? "block" : "none";
    acRenderPeriods();
    acValidate();
  }
  $("btnPricingModal").addEventListener("click", async function() {
    $("pricingModal").classList.add("open");
    $("pricingModalBody").textContent = "正在读取电价设置...";
    try {
      const r = await apiFetch("./api/pricing");
      acPricingState = (r && r.pricing) ? r.pricing : null;
      $("pricingModalBody").innerHTML =
        '<div class="pricing-note">仅适用于交流慢充；直流快充每个站点电价不同，请在每条充电记录展开区手填本次电价。费用按「电池侧充入电量 ÷ 充电效率 × 单价」计算，充电效率可在「车型管理」中设置。</div>'
        + '<div class="pricing-row"><span style="min-width:70px;color:var(--text-sub)">交流计价</span>'
        + '<div class="pricing-seg" id="acModeSeg"><button data-mode="peak" type="button">峰谷电价</button><button data-mode="periods" type="button">分时电价</button></div></div>'
        + '<div id="acPeakEditor"><div class="pricing-row">'
        + '<div class="pricing-field"><label>峰电价</label><input id="acPeakPrice" type="number" step="0.01" min="0"><span>元/kWh</span></div>'
        + '<div class="pricing-field"><label>谷电价</label><input id="acValleyPrice" type="number" step="0.01" min="0"><span>元/kWh</span></div>'
        + '<div class="pricing-field"><label>谷电时段</label><input id="acValleyStart" type="time"><span>~</span><input id="acValleyEnd" type="time"></div>'
        + '</div></div>'
        + '<div id="acPeriodEditor" style="display:none"><div class="pricing-periods" id="acPeriodRows"></div>'
        + '<button id="acAddPeriod" class="charge-mini-btn ghost" type="button">＋ 添加时段（自动拆分最长时段）</button></div>'
        + '<div class="pricing-row" style="margin-top:15px"><button id="acSavePricing" class="pricing-primary" type="button">保存交流电价并重算交流记录</button><span id="acPricingMsg" class="pricing-msg"></span></div>'
        + '<div id="acPricingErr" class="pricing-err"></div>';
      renderAcPricingModal();
    } catch (err) {
      $("pricingModalBody").textContent = "读取失败：" + err.message;
    }
  });
  $("pricingModalBody").addEventListener("click", async function(ev) {
    const modeBtn = ev.target.closest("#acModeSeg button");
    if (modeBtn) {
      acPricingMode = modeBtn.dataset.mode;
      if (acPricingMode === "periods" && acPeriods.length < 2) acPeriods = JSON.parse(JSON.stringify(acDefaultPricing.periods));
      document.querySelectorAll("#acModeSeg button").forEach(b => b.classList.toggle("on", b === modeBtn));
      document.getElementById("acPeakEditor").style.display = acPricingMode === "peak" ? "block" : "none";
      document.getElementById("acPeriodEditor").style.display = acPricingMode === "periods" ? "block" : "none";
      acRenderPeriods(); acValidate(); return;
    }
    const del = ev.target.dataset.del;
    if (del != null) {
      const rm = acPeriods[+del];
      acPeriods = acPeriods.filter((_, j) => j !== +del).map(p => p.end === rm.start ? { ...p, end: rm.end } : p);
      acRenderPeriods(); acValidate(); return;
    }
    if (ev.target.id === "acAddPeriod") {
      const idx = acPeriods.reduce((b, p, i) => acPeriodLen(p) > acPeriodLen(acPeriods[b]) ? i : b, 0);
      const row = acPeriods[idx];
      if (acPeriodLen(row) < 2) return;
      const mid = (chargeHhmmMin(row.start) + Math.floor(acPeriodLen(row) / 2)) % 1440;
      const t = pad2(Math.floor(mid / 60)) + ":" + pad2(mid % 60);
      acPeriods = [...acPeriods.slice(0, idx), { ...row, end: t }, { ...row, start: t }, ...acPeriods.slice(idx + 1)];
      acRenderPeriods(); acValidate(); return;
    }
    if (ev.target.id === "acSavePricing") {
      if (!acValidate()) return;
      const payload = acPricingMode === "peak"
        ? { mode: "peak", peak: Number(document.getElementById("acPeakPrice").value), valley: Number(document.getElementById("acValleyPrice").value),
            valley_start: document.getElementById("acValleyStart").value, valley_end: document.getElementById("acValleyEnd").value }
        : { mode: "periods", periods: acPeriods };
      try {
        const r = await apiFetch("./api/pricing", { method: "PUT", json: payload });
        acPricingState = r.pricing;
        document.getElementById("acPricingMsg").textContent = "✓ 已保存并重算未手填的交流记录";
        if ($("chargeModal").classList.contains("open")) await refreshChargeLedger();
      } catch (err) {
        document.getElementById("acPricingErr").textContent = "保存失败：" + err.message;
      }
    }
  });
  $("pricingModalBody").addEventListener("input", function(ev) {
    const i = ev.target.dataset.i, f = ev.target.dataset.f;
    if (i != null && f != null) acPeriods[+i][f] = f === "price" ? Number(ev.target.value) : ev.target.value;
    if (ev.target.id && ev.target.id.startsWith("ac")) acValidate();
  });

  $("btnAmapModal").addEventListener("click", async function() {
    $("amapModal").classList.add("open");
    $("amapModalBody").textContent = "正在读取高德 Key 配置...";
    try {
      const r = await apiFetch("./api/amap-key");
      const configured = !!(r && r.configured);
      const sourceTxt = r && r.source === "env" ? "环境变量" : (r && r.source === "page" ? "页面配置" : "未配置");
      $("amapModalBody").innerHTML =
        '<div class="pricing-note">魔搭端已内置高德逆地理编码。配置 Web 服务 Key 后，充电/行程采集时由魔搭直接翻译为短地名，手机端同步后无需再次翻译；未配置时透传「经度,纬度」，由手机端用本机 Key 翻译。</div>'
        + '<div class="pricing-row"><span style="min-width:70px;color:var(--text-sub)">当前状态</span>'
        + (configured ? '<span><span class="tag-slow">已配置</span> ' + escHtml(r.masked || "") + '（来源：' + sourceTxt + '）</span>'
          : '<span style="color:var(--text-muted)">未配置</span>') + '</div>'
        + '<div class="pricing-row"><span style="min-width:70px;color:var(--text-sub)">高德 Key</span>'
        + '<input id="amapKeyInput" type="password" placeholder="输入 32 位高德 Web 服务 Key" style="flex:1;max-width:360px;background:rgba(0,0,0,.28);border:1px solid var(--border-strong);border-radius:6px;color:var(--text-main);padding:7px 10px;font-size:12.5px" autocomplete="off"></div>'
        + '<div class="pricing-row" style="margin-top:14px"><button id="amapTestBtn" class="charge-mini-btn ghost" type="button">测试连通与配额</button>'
        + '<button id="amapSaveBtn" class="pricing-primary" type="button">保存 Key</button>'
        + '<button id="amapClearBtn" class="charge-mini-btn ghost" type="button">清空（恢复透传经纬度）</button>'
        + '<button id="amapBackfillBtn" class="charge-mini-btn ghost" type="button">回填历史经纬度地址</button></div>'
        + '<div id="amapMsg" class="pricing-msg" style="margin-top:10px"></div>';
    } catch (err) {
      $("amapModalBody").textContent = "读取失败：" + err.message;
    }
  });
  $("amapModalBody").addEventListener("click", async function(ev) {
    const msg = $("amapMsg");
    if (!msg) return;
    const val = () => ($("amapKeyInput") ? $("amapKeyInput").value.trim() : "");
    if (ev.target.id === "amapTestBtn") {
      msg.textContent = "正在测试高德接口...";
      try {
        const r = await apiFetch("./api/amap-key/test", { method: "POST", json: { key: val() } });
        msg.textContent = r.ok ? ("✓ 测试成功：" + (r.short || r.address || "已返回地址")) : ("✗ 测试失败：" + (r.error || "未知错误"));
      } catch (err) { msg.textContent = "✗ 测试失败：" + err.message; }
      return;
    }
    if (ev.target.id === "amapSaveBtn") {
      if (!val()) { msg.textContent = "请先输入高德 Web 服务 Key"; return; }
      try {
        const r = await apiFetch("./api/amap-key", { method: "PUT", json: { key: val() } });
        msg.textContent = "✓ 已保存：" + (r.masked || "") + "，后续充电采集将直接翻译地址";
      } catch (err) { msg.textContent = "✗ 保存失败：" + err.message; }
      return;
    }
    if (ev.target.id === "amapClearBtn") {
      try {
        await apiFetch("./api/amap-key", { method: "PUT", json: { key: "" } });
        $("amapKeyInput").value = "";
        msg.textContent = "✓ 已清空，恢复透传经纬度由手机端翻译";
      } catch (err) { msg.textContent = "✗ 清空失败：" + err.message; }
      return;
    }
    if (ev.target.id === "amapBackfillBtn") {
      msg.textContent = "正在回填历史经纬度地址...";
      try {
        const r = await apiFetch("./api/amap-key/backfill", { method: "POST", json: {} });
        msg.textContent = "✓ 检查 " + r.checked + " 条，回填 " + r.filled + " 条";
        if ($("chargeModal").classList.contains("open")) await refreshChargeLedger();
      } catch (err) { msg.textContent = "✗ 回填失败：" + err.message; }
    }
  });

  // ===== 驻车实时掉电观察卡片（始终渲染：观察中 / 等待观察 / 暂不可用）=====
  let healthLiveTimer = null;
  let healthLiveLoading = false;

  function stopHealthLiveTimer() {
    if (healthLiveTimer) { clearInterval(healthLiveTimer); healthLiveTimer = null; }
  }

  function healthLiveInactiveText(lv) {
    const live = (lv && lv.live_vehicle) || {};
    const reason = (lv && lv.reason) || "";
    if (reason === "driving" || live.is_driving) return "车辆正在行驶，驻车观察已暂停；停车锁车并完成一次云端采样后自动开始记录。";
    if (reason === "charging" || live.charge_state === 1) return "车辆正在充电，充电期间不做驻车掉电观察；拔枪静置并完成一次云端采样后自动恢复。";
    if (reason === "charged" || live.charge_state === 2) return "车辆已充满（充电枪可能仍连接），属于驻车静置状态；云端完成下一次驻车采样后会自动开始掉电观察。";
    if (reason === "scheduled" || live.charge_state === 4) return "车辆已插枪、正在等待预约充电开始（尚未充电），仍属于驻车静置；云端完成下一次驻车采样后会自动开始掉电观察。";
    if (reason === "discharging" || live.charge_state === 6) return "车辆处于对外放电状态，暂不做驻车掉电观察；停止放电并静置后自动恢复。";
    if (reason === "no_sample") return "云端尚未获取到最新车况采样（服务可能刚唤醒或重启），通常完成首次轮询（1 分钟内）后自动开始观察。";
    if (reason === "no_vin") return "云端尚未绑定车辆 VIN，无法开始驻车观察。";
    return "车辆已驻车，等待云端完成下一次驻车采样后自动开始观察。";
  }

  function renderHealthLiveHtml(lv) {
    const live = (lv && lv.live_vehicle) || {};
    const updatedTxt = "更新于 " + fmtHHMMSS((lv && lv.server_ts_ms) || Date.now());
    const refreshBtn = '<button id="healthLiveRefreshBtn" type="button" title="立即刷新实时驻车观察" style="margin-left:8px;padding:2px 9px;border-radius:999px;border:1px solid var(--border-soft);background:var(--bg-inset);color:var(--text-sub);font-size:11px;cursor:pointer;">刷新</button>';
    if (lv && lv.error) {
      return '<div style="margin-bottom:18px;padding:12px 14px;border-radius:10px;background:var(--bg-inset);border:1px solid var(--border-soft);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
        '<strong style="font-size:13px;color:var(--text-sub);">⚠️ 当前驻车实时掉电（观察中）</strong>' +
        '<span style="font-size:11px;color:var(--text-muted);white-space:nowrap;">' + updatedTxt + refreshBtn + '</span></div>' +
        '<div style="font-size:12px;color:var(--text-muted);">实时驻车观察暂不可用：' + escHtml(lv.error) + '</div></div>';
    }
    if (lv && lv.active && lv.watch) {
      const w = lv.watch;
      const drop = w.soc_drop_pct != null ? Number(w.soc_drop_pct) : 0;
      const dur = w.duration_hours != null ? Number(w.duration_hours) : 0;
      const socSpan = (w.start_soc != null && w.current_soc != null)
        ? Number(w.start_soc).toFixed(1) + '% → ' + Number(w.current_soc).toFixed(1) + '%'
        : '--';
      const dropTxt = (drop >= 0 ? '-' : '+') + Math.abs(drop).toFixed(1) + '%';
      const dropColor = drop >= 0 ? '#fca5a5' : '#86efac';
      const rangeSpan = (w.start_range_km != null && w.current_range_km != null)
        ? Number(w.start_range_km).toFixed(0) + ' km → ' + Number(w.current_range_km).toFixed(0) + ' km'
        : (w.current_range_km != null || live.remaining_range_km != null
          ? Number(w.current_range_km != null ? w.current_range_km : live.remaining_range_km).toFixed(0) + ' km'
          : '--');
      const rangeDrop = w.range_drop_km != null ? Number(w.range_drop_km) : 0;
      const rangeDropTxt = (rangeDrop >= 0 ? '-' : '+') + Math.abs(rangeDrop).toFixed(0) + ' km';
      const rangeDropColor = rangeDrop >= 0 ? '#fca5a5' : '#86efac';
      const tempTxt = w.min_battery_temp_c != null ? Number(w.min_battery_temp_c).toFixed(1) + ' °C' : '--';
      const sentryTxt = Math.round((Number(w.sentry_active_ratio) || 0) * 100) + '%';
      return '<div style="margin-bottom:18px;padding:12px 14px;border-radius:10px;background:var(--bg-inset);border:1px solid var(--border-soft);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:9px;">' +
        '<strong style="font-size:13px;">🟢 当前驻车实时掉电（观察中）</strong>' +
        '<span style="font-size:11px;color:var(--text-muted);white-space:nowrap;">仅展示 · 不计入归档</span></div>' +
        '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:9px;font-size:12px;">' +
        '<div><div style="color:var(--text-muted);margin-bottom:3px;">驻车起点</div><div>' + escHtml(fmtDateTimeFull(w.start_ts_ms)) + '</div></div>' +
        '<div><div style="color:var(--text-muted);margin-bottom:3px;">已驻车时长</div><div>' + dur.toFixed(1) + ' h</div></div>' +
        '<div><div style="color:var(--text-muted);margin-bottom:3px;">SOC 变化</div><div>' + socSpan + ' <span style="color:' + dropColor + ';">' + dropTxt + '</span></div></div>' +
        '<div><div style="color:var(--text-muted);margin-bottom:3px;">剩余续航变化</div><div>' + rangeSpan + (w.range_drop_km != null ? ' <span style="color:' + rangeDropColor + ';">' + rangeDropTxt + '</span>' : '') + '</div></div>' +
        '<div><div style="color:var(--text-muted);margin-bottom:3px;">驻车最低电池温</div><div>' + tempTxt + '</div></div>' +
        '<div><div style="color:var(--text-muted);margin-bottom:3px;">哨兵占比</div><div>' + sentryTxt + '</div></div>' +
        '</div>' +
        '<div style="color:var(--text-muted);font-size:11px;margin-top:9px;">实时观察不写库；累计掉电达到 0.1% SOC 且满足时长门槛后，才会写入下方归档表。' + (w.range_baseline_incomplete ? ' 起点剩余续航自本次升级后首次采样开始记录，此前变化无法回溯。' : '') + '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:8px;padding-top:7px;border-top:1px dashed var(--border-soft);font-size:11px;color:var(--text-muted);">' +
        '<span>每 15 秒自动刷新 · ' + updatedTxt + '</span>' + refreshBtn + '</div>' +
        '</div>';
    }
    const parts = [];
    if (live.soc != null) parts.push("SOC " + Number(live.soc).toFixed(1) + "%");
    if (live.remaining_range_km != null) parts.push("续航 " + Math.round(Number(live.remaining_range_km)) + " km");
    if (live.min_battery_temp_c != null) parts.push("电池最低温 " + Number(live.min_battery_temp_c).toFixed(1) + " °C");
    if (live.sentry_mode === true) parts.push("哨兵开启");
    const liveTs = live.received_at_ms || live.ts_ms;
    const liveLine = parts.length
      ? '<div style="margin-top:8px;font-size:11.5px;color:var(--text-sub);">当前车况：' + escHtml(parts.join(" · ")) + (liveTs ? '（采样于 ' + escHtml(fmtDateTimeFull(liveTs)) + '）' : '') + '</div>'
      : '';
    return '<div style="margin-bottom:18px;padding:12px 14px;border-radius:10px;background:var(--bg-inset);border:1px solid var(--border-soft);">' +
      '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
      '<strong style="font-size:13px;color:var(--text-sub);">⚪ 当前驻车实时掉电（等待观察）</strong>' +
      '<span style="font-size:11px;color:var(--text-muted);white-space:nowrap;">' + updatedTxt + refreshBtn + '</span></div>' +
      '<div style="font-size:12px;color:var(--text-sub);line-height:1.55;">' + escHtml(healthLiveInactiveText(lv)) + '</div>' +
      liveLine +
      '<div style="color:var(--text-muted);font-size:11px;margin-top:8px;">实时观察不写库；驻车静置并完成采样后自动累计，累计掉电达到 0.1% SOC 且满足时长门槛后写入下方归档表。</div></div>';
  }

  async function refreshHealthLiveCard() {
    if (healthLiveLoading) return;
    if (!$("healthModal").classList.contains("open")) { stopHealthLiveTimer(); return; }
    healthLiveLoading = true;
    try {
      const lv = await apiFetch("./api/parked-drains/live").catch(e => ({ active: false, error: e.message }));
      const box = $("healthLiveCard");
      if (box && $("healthModal").classList.contains("open")) box.innerHTML = renderHealthLiveHtml(lv);
    } finally {
      healthLiveLoading = false;
    }
  }

  function startHealthLiveTimer() {
    stopHealthLiveTimer();
    healthLiveTimer = setInterval(refreshHealthLiveCard, 15000);
  }

  $("btnHealthModal").addEventListener("click", async function() {
    $("healthModal").classList.add("open");
    $("healthModalBody").textContent = "正在读取驻车掉电与每日健康快照...";
    stopHealthLiveTimer();
    try {
      const [dr, hs, lv] = await Promise.all([
        apiFetch("./api/parked-drains?limit=200"),
        apiFetch("./api/health-snapshots?limit=120"),
        apiFetch("./api/parked-drains/live").catch(e => ({ active: false, error: e.message }))
      ]);
      const drains = (dr && Array.isArray(dr.items)) ? dr.items : [];
      const snaps = (hs && Array.isArray(hs.items)) ? hs.items : [];
      let html = '<div id="healthLiveCard">' + renderHealthLiveHtml(lv) + '</div>';
      // 按月分组的折叠表头：与充电账本月分组共用 .charge-month-row 样式，点击展开/收起整月
      const ymOfMs = (ms) => {
        const d = new Date(Number(ms || 0) + 8 * 3600000);
        return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1);
      };
      const ymLabel = (ym) => ym.slice(0, 4) + "年" + Number(ym.slice(5)) + "月";
      const healthMonthHead = (kind, ym, count, sumTxt, cols) => {
        const key = kind + ":" + ym;
        const collapsed = healthCollapsedGroups.has(key);
        return '<tr class="charge-month-row health-month-row" data-health-toggle="' + kind + '" data-month="' + escHtml(ym) + '"><td colspan="' + cols + '"><div class="charge-month-inner">'
          + '<span class="charge-month-caret' + (collapsed ? '' : ' open') + '">▸</span>'
          + '<span class="charge-month-title">' + ymLabel(ym) + '</span>'
          + '<span class="tag-slow">' + count + ' 条</span>'
          + '<span class="charge-month-sum">' + sumTxt + '</span></div></td></tr>';
      };
      const healthMonthAttr = (kind, ym) => {
        const key = kind + ":" + ym;
        return ' data-health-key="' + escHtml(key) + '"' + (healthCollapsedGroups.has(key) ? ' style="display:none"' : '');
      };
      html += '<h4 style="margin-bottom:8px;">1. 最近锁车静置 / 哨兵掉电记录（按月折叠）</h4>';
      if (!drains.length) {
        html += '<div style="color:var(--text-muted);margin-bottom:18px;">暂无长时驻车掉电记录</div>';
      } else {
        const drainGroups = new Map();
        for (const d of drains) {
          const ym = ymOfMs(d.start_time_ms);
          if (!drainGroups.has(ym)) drainGroups.set(ym, []);
          drainGroups.get(ym).push(d);
        }
        let drainRows = '';
        for (const [ym, group] of drainGroups) {
          const monthDrop = group.reduce((s2, d) => s2 + Number(d.soc_drop_pct || 0), 0);
          drainRows += healthMonthHead("drain", ym, group.length, "累计掉电 " + monthDrop.toFixed(1) + "%", 6);
          drainRows += group.map(d => {
            const drop = Number(d.soc_drop_pct || 0);
            const socSpan = (d.start_soc != null && d.end_soc != null)
              ? Number(d.start_soc).toFixed(1) + '% → ' + Number(d.end_soc).toFixed(1) + '%'
              : '--';
            const dropTxt = (drop >= 0 ? '-' : '+') + Math.abs(drop).toFixed(1) + '%';
            const dropColor = drop >= 0 ? '#fca5a5' : '#86efac';
            const rangeSpan = (d.start_range_km != null && d.end_range_km != null)
              ? Number(d.start_range_km).toFixed(0) + ' km → ' + Number(d.end_range_km).toFixed(0) + ' km'
              : '--';
            const rangeDrop = (d.start_range_km != null && d.end_range_km != null)
              ? Number(d.start_range_km) - Number(d.end_range_km) : null;
            const rangeDropTxt = rangeDrop != null
              ? (rangeDrop >= 0 ? '-' : '+') + Math.abs(rangeDrop).toFixed(0) + ' km'
              : '';
            const rangeDropColor = rangeDrop != null && rangeDrop < 0 ? '#86efac' : '#fca5a5';
            const tempTxt = d.min_battery_temp_c != null ? Number(d.min_battery_temp_c).toFixed(1) + ' °C' : '--';
            return '<tr' + healthMonthAttr("drain", ym) + '><td>' + fmtParkedPeriodHtml(d.start_time_ms, d.end_time_ms) +
              '</td><td style="white-space:nowrap;">' + Number(d.duration_hours || 0).toFixed(1) + ' h</td><td>' +
              '<span style="white-space:nowrap;">' + socSpan + '</span> ' +
              '<span style="white-space:nowrap;color:' + dropColor + ';">' + dropTxt + '</span> ' +
              '<span style="white-space:nowrap;color:var(--text-sub);">(' + Number(d.energy_kwh || 0).toFixed(2) + ' kWh)</span>' +
              '</td><td style="white-space:nowrap;">' + rangeSpan + (rangeDropTxt ? ' <span style="color:' + rangeDropColor + ';">' + rangeDropTxt + '</span>' : '') + '</td>' +
              '<td style="white-space:nowrap;">' + tempTxt + '</td>' +
              '<td style="white-space:nowrap;">' + Math.round((Number(d.sentry_active_ratio) || 0) * 100) + '%</td></tr>';
          }).join("");
        }
        html += '<table class="data-table" style="margin-bottom:20px;"><thead><tr><th>静置时段</th><th style="white-space:nowrap;">时长</th><th>SOC 变化</th><th>剩余续航变化</th><th style="white-space:nowrap;">驻车最低电池温</th><th style="white-space:nowrap;">哨兵占比</th></tr></thead><tbody>' +
          drainRows + '</tbody></table>';
      }
      html += '<h4 style="margin-bottom:8px;">2. 每日四轮胎压与动力电池最低温快照（按月折叠）</h4>' +
        '<div style="color:var(--text-muted);font-size:12px;margin:-4px 0 8px;">电池最低温按自然日汇总行车、驻车与充电采样取最低值；胎压仅在车辆上报时记录，未上报显示 --（不影响温度记录）。</div>';
      if (!snaps.length) {
        html += '<div style="color:var(--text-muted);">暂无每日健康趋势快照</div>';
      } else {
        const fmtP = (v) => v != null ? (Number(v) / 100).toFixed(2) + " bar" : "--";
        const snapGroups = new Map();
        for (const s of snaps) {
          const ym = String(s.day_key || "").slice(0, 7);
          if (!/^\d{4}-\d{2}$/.test(ym)) continue;
          if (!snapGroups.has(ym)) snapGroups.set(ym, []);
          snapGroups.get(ym).push(s);
        }
        let snapRows = '';
        for (const [ym, group] of snapGroups) {
          const temps = group.map(s => s.min_battery_temp_c).filter(v => v != null && isFinite(Number(v))).map(Number);
          const minTxt = temps.length ? "月最低 " + Math.min(...temps).toFixed(1) + " °C" : "月最低 --";
          snapRows += healthMonthHead("snap", ym, group.length, minTxt, 4);
          snapRows += group.map(s => '<tr' + healthMonthAttr("snap", ym) + '><td>' + escHtml(s.day_key) + '</td><td>' + fmtP(s.lf_kpa) + ' / ' + fmtP(s.rf_kpa) + '</td><td>' +
            fmtP(s.lr_kpa) + ' / ' + fmtP(s.rr_kpa) + '</td><td>' + (s.min_battery_temp_c != null ? Number(s.min_battery_temp_c).toFixed(1) + ' °C' : '--') + '</td></tr>').join("");
        }
        html += '<table class="data-table"><thead><tr><th>日期</th><th>左前/右前</th><th>左后/右后</th><th>电池最低温</th></tr></thead><tbody>' +
          snapRows + '</tbody></table>';
      }
      $("healthModalBody").innerHTML = html;
      startHealthLiveTimer();
    } catch (err) {
      $("healthModalBody").textContent = "读取失败：" + err.message;
    }
  });

  $("healthModalBody").addEventListener("click", function(ev) {
    if (ev.target.closest("#healthLiveRefreshBtn")) { refreshHealthLiveCard(); return; }
    const head = ev.target.closest("tr[data-health-toggle]");
    if (!head) return;
    const key = head.dataset.healthToggle + ":" + head.dataset.month;
    const willCollapse = !healthCollapsedGroups.has(key);
    if (willCollapse) healthCollapsedGroups.add(key); else healthCollapsedGroups.delete(key);
    const caret = head.querySelector(".charge-month-caret");
    if (caret) caret.classList.toggle("open", !willCollapse);
    document.querySelectorAll("#healthModalBody tr[data-health-key]").forEach(tr => {
      if (tr.dataset.healthKey === key) tr.style.display = willCollapse ? "none" : "";
    });
  });

  function redactStatusForAdminDisplay(st) {
    if (!st || typeof st !== "object") return st;
    const copy = Object.assign({}, st);
    if (copy.live_vehicle && typeof copy.live_vehicle === "object") {
      const lvCopy = Object.assign({}, copy.live_vehicle);
      if (lvCopy.lat != null) lvCopy.lat = "<已脱敏>";
      if (lvCopy.lon != null) lvCopy.lon = "<已脱敏>";
      if (lvCopy.location_name) lvCopy.location_name = "<已脱敏>";
      copy.live_vehicle = lvCopy;
    }
    return copy;
  }

  async function openAdminModalAndRefresh() {
    $("adminModal").classList.add("open");
    try {
      const st = await apiFetch("./api/status");
      statusData = st;
      if (st && st.live_vehicle !== undefined) liveVehicleData = st.live_vehicle;
      renderTopBar();
      $("admOutput").textContent = JSON.stringify(redactStatusForAdminDisplay(st), null, 2);
    } catch (err) {
      $("admOutput").textContent = "获取失败：" + err.message;
    }
  }
  $("btnAdminModal").addEventListener("click", openAdminModalAndRefresh);
  $("statStorageWrap").addEventListener("click", openAdminModalAndRefresh);

  // ==================== 车型管理：车型/电池容量/充电效率 ====================
  // 车型容量表移植自零控 App app/src/data/batteryPacks.ts（第三项为容量口径：标称/可用）
  const VM_PACKS = {
    "T03": { bev: [["200 km", 21.6, "标称"], ["310 km", 31.9, "标称"], ["403 km · 2023款起", 41.3, "标称"], ["403 km · 2020款", 36.5, "标称"], ["403 km · 2021款 38 kWh 电池", 38, "标称"], ["403 km · 2021款 41 kWh 电池", 41, "标称"]] },
    "A05": { bev: [["405 km", 39.8, "标称"], ["510 km", 53, "标称"]] },
    "A10": { bev: [["403 km", 39.8, "标称"], ["505 km", 53, "标称"]] },
    "B01": { bev: [["430 km", 43.9, "标称"], ["550 km", 56.2, "标称"], ["650 km", 67.1, "标称"], ["590 km · 2027款", 60.8, "标称"], ["670 km · 2027款", 69.7, "标称"]] },
    "B10": { bev: [["510 km · 2025款", 56.2, "标称"], ["600 km · 2025款", 67.1, "标称"], ["540 km · 2027款", 60.8, "标称"], ["610 km · 2027款", 69.7, "标称"]] },
    "LAFA5": { bev: [["515 km · 2026款", 56.2, "标称"], ["605 km · 2026款", 67.1, "标称"], ["640 km · 2027款预售", 69.7, "标称"]] },
    "C10": { bev: [["410 km · 2024款", 52.9, "标称"], ["530 km 后驱", 67, "可用"], ["605 km · 2026款", 74.9, "标称"], ["660 km · 2027款", 81.9, "标称"]], reev: [["210 km · 2024/2026款", 28.4, "标称"], ["290 km · 2027款", 38.7, "标称"]] },
    "C11": { bev: [["515 km · 2024款", 69.2, "标称"], ["580 km 后驱 · 2024款", 78.5, "标称"], ["580 km 四驱", 89.97, "标称"], ["640 km · 2026/2027款", 81.9, "标称"]], reev: [["180/200 km · 2023/2024款", 30.1, "标称"], ["285/300 km · 2023/2024款", 43.74, "标称"], ["300 km · 2026/2027款", 41.7, "标称"]] },
    "C16": { bev: [["520 km · 2024款", 67.7, "标称"], ["580 km · 2024/2026款", 74.9, "标称"], ["630 km · 2026/2027款", 81.9, "标称"]], reev: [["200 km · 2024/2026款", 28.4, "标称"], ["280 km · 2026款", 38.7, "标称"], ["280 km · 2027款", 38.9, "标称"]] },
    "D19": { bev: [["620 km", 99.6, "标称"], ["680/720 km", 115, "标称"]], reev: [["400 km", 63.7, "标称"], ["500 km", 80.3, "标称"]] },
    "D99": { bev: [["700 km", 115, "标称"]], reev: [["480 km", 80.3, "标称"]] },
    "C01": { bev: [["525 km", 62.8, "标称"], ["625 km · 2024款", 78.5, "标称"], ["2022/2023款长续航", 78.54, "标称"], ["超长续航／四驱", 90, "标称"]], reev: [["216 km", 30.1, "标称"], ["316 km", 43.7, "标称"]] },
    "S01": { bev: [["380 版", 35.6, "标称"], ["460 版", 48, "标称"]] }
  };
  let vmState = null;
  function vmPacksFor(series, power) {
    const fam = VM_PACKS[series] || {};
    return fam[power] || [];
  }
  function vmNumber(v, min, max) {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  }
  function vmReadValues() {
    const cap = vmNumber($("vmKwh") ? $("vmKwh").value : null, 10, 200);
    const acEff = vmNumber($("vmAcEff") ? $("vmAcEff").value : null, 50, 100);
    const dcEff = vmNumber($("vmDcEff") ? $("vmDcEff").value : null, 50, 100);
    return { capacity: cap, acEff: acEff, dcEff: dcEff };
  }
  function vmValidate() {
    const v = vmReadValues();
    if (v.capacity === null) { $("vmMsg").className = "vm-msg err"; $("vmMsg").textContent = "请选择车型版本或手动填写 10–200 kWh 的电池容量"; return null; }
    if (v.acEff === null || v.dcEff === null) { $("vmMsg").className = "vm-msg err"; $("vmMsg").textContent = "交流/直流充电效率须为 50%–100%"; return null; }
    return { capacity: Math.round(v.capacity * 100) / 100, acEff: Math.round(v.acEff * 10) / 10, dcEff: Math.round(v.dcEff * 10) / 10 };
  }
  function vmUpdatePreview() {
    const el = $("vmPreview");
    if (!el || !vmState) return;
    const v = vmReadValues();
    if (v.acEff !== null) vmState.acEff = v.acEff;
    if (v.dcEff !== null) vmState.dcEff = v.dcEff;
    if (v.capacity !== null) vmState.capacity = v.capacity;
    const acEff = v.acEff !== null ? v.acEff : 90;
    const cap = v.capacity !== null ? v.capacity : vmState.capacity;
    const exKwh = vmState.exampleKwh, exPrice = vmState.examplePrice;
    const grid = exKwh * 100 / acEff;
    const cost = grid * exPrice;
    const oldCost = exKwh * exPrice;
    const capNote = vmState.profile && vmState.profile.battery_capacity_kwh != null
      ? "档案容量 " + Number(vmState.profile.battery_capacity_kwh).toFixed(1) + " kWh → " + cap.toFixed(2).replace(/0$/, "") + " kWh · "
      : "容量 " + cap.toFixed(2).replace(/0$/, "") + " kWh · ";
    el.innerHTML = "<small>保存后影响预览 · 以示例慢充 " + exKwh.toFixed(2) + " kWh（电池侧）、均价 ¥" + exPrice.toFixed(2) + " 为例</small>"
      + capNote + "电网取电 <b>" + grid.toFixed(2) + " kWh</b>（含损耗 " + (grid - exKwh).toFixed(2) + " kWh）· 估算电费 <b>¥" + cost.toFixed(2) + "</b>"
      + "（未校正 ¥" + oldCost.toFixed(2) + "；交流效率 " + acEff.toFixed(1) + "%）";
  }
  function vmRender() {
    const s = vmState;
    const packs = vmPacksFor(s.series, s.power);
    const isManual = s.source === "manual";
    const badge = s.profile && s.profile.battery_capacity_kwh != null
      ? '<span class="vm-badge ok">已手动设置 ' + Number(s.profile.battery_capacity_kwh).toFixed(2).replace(/0$/, "") + ' kWh</span>'
      : '<span class="vm-badge">当前：车型估算 ' + Number(s.estimatedCap).toFixed(1) + ' kWh</span>';
    const packHtml = packs.length ? packs.map((p, i) => {
      const on = !isManual && i === s.packIdx;
      return '<div class="vm-pack' + (on ? ' on' : '') + '" data-pack="' + i + '"><span>' + escHtml(p[0]) + ' <small style="color:var(--text-sub)">' + p[2] + '容量</small></span><b>' + p[1] + ' kWh</b></div>';
    }).join("") : '<div class="vm-section-sub">该车型组合未收录容量，请切换「手动填写」。</div>';
    $("vehicleModalBody").innerHTML =
      '<div class="vm-head"><div><div class="vm-head-title">车辆档案与能耗口径</div>'
      + '<div class="vm-head-sub">VIN ' + escHtml(s.vin || "未绑定") + ' · 官方识别车系 ' + escHtml(s.carType || "未知") + ' · 保存后立即生效，无需重启</div></div>' + badge + '</div>'
      + '<div class="vm-section"><div class="vm-section-title">车型与电池容量</div>'
      + '<div class="vm-section-sub">容量表与零控 App 一致；未手动设置前仅按车系粗略估算，不区分续航版本</div>'
      + '<div class="vm-grid3">'
      + '<div class="vm-field"><label>车系</label><select id="vmSeries">' + Object.keys(VM_PACKS).map(k => '<option value="' + k + '"' + (k === s.series ? ' selected' : '') + '>' + k + '</option>').join("") + '</select></div>'
      + '<div class="vm-field"><label>动力类型</label><select id="vmPower"><option value="bev"' + (s.power === "bev" ? ' selected' : '') + '>纯电</option><option value="reev"' + (s.power === "reev" ? ' selected' : '') + '>增程</option></select></div>'
      + '<div class="vm-field"><label>容量来源</label><select id="vmSource"><option value="preset"' + (!isManual ? ' selected' : '') + '>按车型版本选择</option><option value="manual"' + (isManual ? ' selected' : '') + '>手动填写</option></select></div>'
      + '</div><div id="vmPacks" class="vm-packs">' + packHtml + '</div>'
      + '<div id="vmManual" class="vm-field" style="margin-top:9px;' + (isManual ? '' : 'display:none') + '"><label>手动容量 (kWh) · 范围 10–200，两位小数</label>'
      + '<input id="vmKwh" type="number" min="10" max="200" step="0.01" value="' + s.capacity + '" style="max-width:180px"></div></div>'
      + '<div class="vm-section"><div class="vm-section-title">充电效率</div>'
      + '<div class="vm-section-sub">只用于把「电池侧充入电量」折算为「电网取电量」和电费；不改变充入电量、功率与百公里电耗；填 100% 即不校正</div>'
      + '<div class="vm-grid2">'
      + '<div class="vm-eff"><span>交流慢充</span><span><input id="vmAcEff" type="number" min="50" max="100" step="0.1" value="' + s.acEff + '"> %</span></div>'
      + '<div class="vm-eff"><span>直流快充</span><span><input id="vmDcEff" type="number" min="50" max="100" step="0.1" value="' + s.dcEff + '"> %</span></div>'
      + '</div></div>'
      + '<div id="vmPreview" class="vm-preview"></div>'
      + '<div class="vm-options"><label><input id="vmRecalc" type="checkbox"> 同时重算历史估算值（默认不勾，仅影响新采样）</label>'
      + '<small>勾选后按新容量重算历史「ΔSOC × 容量」推算值；官方度数与手填实付金额不变</small></div>'
      + '<div class="vm-actions"><span id="vmMsg" class="vm-msg"></span>'
      + '<button class="pill-btn" data-close="vehicleModal" type="button">取消</button>'
      + '<button id="vmSave" class="pricing-primary" type="button">保存档案</button></div>';
    vmUpdatePreview();
  }
  $("btnVehicleModal").addEventListener("click", async function() {
    $("vehicleModal").classList.add("open");
    $("vehicleModalBody").textContent = "正在读取车辆档案...";
    try {
      const [st, profRes, ledger] = await Promise.all([
        apiFetch("./api/status"),
        apiFetch("./api/vehicle-profile"),
        apiFetch("./api/charge-ledger?limit=200").catch(() => null)
      ]);
      statusData = st;
      const sess = (st && st.session) || {};
      const prof = (profRes && profRes.profile) || null;
      const vin = (profRes && profRes.vin) || sess.vin || "";
      const carType = String((prof && prof.model) || sess.car_type || "").toUpperCase();
      const family = Object.keys(VM_PACKS).find(k => carType.indexOf(k) === 0) || "A10";
      const power = prof && prof.power_type === "range_extender" ? "reev" : "bev";
      const packs = vmPacksFor(family, power);
      const matchIdx = prof && prof.battery_capacity_kwh != null
        ? packs.findIndex(p => Math.abs(Number(p[1]) - Number(prof.battery_capacity_kwh)) < 0.05) : -1;
      const manual = !!(prof && prof.battery_capacity_kwh != null && matchIdx < 0);
      const single = packs.length === 1 ? 0 : -1;
      const capacity = prof && prof.battery_capacity_kwh != null ? Number(prof.battery_capacity_kwh)
        : (matchIdx >= 0 ? packs[matchIdx][1] : 53.0);
      const cycles = (ledger && Array.isArray(ledger.cycles)) ? ledger.cycles : [];
      const acCycle = cycles.find(c => !c.is_fast_charge && c.energy_kwh != null
        && c.ext && (c.ext.auto_price_cny != null || c.ext.manual_price_cny != null));
      const exKwh = acCycle ? Number(acCycle.energy_kwh) : 43.78;
      const exPrice = acCycle ? Number(acCycle.ext.manual_price_cny != null ? acCycle.ext.manual_price_cny : acCycle.ext.auto_price_cny) : 0.47;
      vmState = {
        vin: vin, carType: sess.car_type || family, profile: prof, estimatedCap: 53.0,
        series: family, power: power, source: manual ? "manual" : "preset",
        packIdx: manual ? -1 : (matchIdx >= 0 ? matchIdx : single),
        capacity: capacity,
        acEff: prof && prof.ac_charge_efficiency_pct != null ? Number(prof.ac_charge_efficiency_pct) : 90,
        dcEff: prof && prof.dc_charge_efficiency_pct != null ? Number(prof.dc_charge_efficiency_pct) : 92,
        exampleKwh: exKwh > 0 ? exKwh : 43.78, examplePrice: exPrice > 0 ? exPrice : 0.47
      };
      vmRender();
    } catch (err) {
      $("vehicleModalBody").textContent = "读取失败：" + err.message;
    }
  });
  $("vehicleModalBody").addEventListener("change", function(ev) {
    if (!vmState) return;
    const t = ev.target;
    if (t.id === "vmSeries" || t.id === "vmPower") {
      vmState.series = t.id === "vmSeries" ? t.value : vmState.series;
      vmState.power = t.id === "vmPower" ? t.value : vmState.power;
      const packs = vmPacksFor(vmState.series, vmState.power);
      vmState.packIdx = packs.length === 1 ? 0 : -1;
      vmState.capacity = vmState.packIdx >= 0 ? packs[0][1] : vmState.capacity;
      vmRender();
    } else if (t.id === "vmSource") {
      vmState.source = t.value;
      vmRender();
    } else vmUpdatePreview();
  });
  $("vehicleModalBody").addEventListener("click", function(ev) {
    const t = ev.target.closest(".vm-pack");
    if (t && vmState) {
      const p = vmPacksFor(vmState.series, vmState.power)[Number(t.dataset.pack)];
      if (p) { vmState.packIdx = Number(t.dataset.pack); vmState.capacity = p[1]; vmRender(); }
      return;
    }
    if (ev.target.id === "vmSave") vmSave();
  });
  $("vehicleModalBody").addEventListener("input", vmUpdatePreview);
  async function vmSave() {
    const v = vmValidate();
    if (!v || !vmState) return;
    const msg = $("vmMsg");
    msg.className = "vm-msg";
    msg.textContent = "正在保存...";
    try {
      const profile = Object.assign({}, vmState.profile || {}, {
        updated_at_ms: Date.now(),
        model: vmState.series,
        power_type: vmState.power === "bev" ? "pure_electric" : "range_extender",
        battery_capacity_kwh: v.capacity,
        ac_charge_efficiency_pct: v.acEff,
        dc_charge_efficiency_pct: v.dcEff
      });
      const saved = await apiFetch("./api/vehicle-profile/sync", { method: "POST", json: { vin: vmState.vin, profile: profile } });
      let recalcMsg = "";
      if ($("vmRecalc").checked) {
        const rr = await apiFetch("./api/vehicle-profile/recalc", { method: "POST", json: { vin: vmState.vin, capacity_kwh: v.capacity } });
        recalcMsg = "；已重算历史估算（充电 " + rr.charges + " / 行程 " + rr.trips + " / 驻车 " + rr.parked_drains + " 条）";
      }
      chargeLedgerCache = null;
      chargeOpenIds.clear();
      vmState.profile = saved && saved.profile ? saved.profile : profile;
      msg.textContent = "已保存" + recalcMsg;
      reloadAllData(true);
      setTimeout(() => $("vehicleModal").classList.remove("open"), 900);
    } catch (err) {
      msg.className = "vm-msg err";
      msg.textContent = "保存失败：" + err.message;
    }
  }
  function closeOfficialStatsModal() {
    $("officialStatsModal").classList.remove("open");
    $("officialStatsFrame").src = "about:blank";
  }
  $("btnOfficialStats").addEventListener("click", function() {
    const frame = $("officialStatsFrame");
    frame.onload = () => {
      try {
        // 官方统计页内右上角不再显示「关闭」按钮（原「返回行程工作台」链接）：隐藏该链接，
        // 关闭弹窗使用弹窗外层 × / 点击遮罩 / Esc，页内右上角仅保留「刷新」。
        const back = frame.contentDocument && frame.contentDocument.querySelector('.top-actions a[href="./"]');
        if (back) back.style.display = "none";
      } catch (_e) {}
    };
    frame.src = "./official-stats?t=" + Date.now();
    $("officialStatsModal").classList.add("open");
  });
  $("btnOfficialStatsClose").addEventListener("click", closeOfficialStatsModal);

  // ==================== 多次轨迹叠加（按车速着色，纯读魔搭本地数据库） ====================
  function overlayDateKey(ms) {
    const d = new Date(Number(ms) || 0);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function overlayFilteredTrips() {
    const from = $("ovDateFrom").value;
    const to = $("ovDateTo").value;
    const fromMs = from ? new Date(from + "T00:00:00").getTime() : -Infinity;
    const toMs = to ? new Date(to + "T23:59:59.999").getTime() : Infinity;
    return allTrips
      .filter(t => (Number(t.start_time_ms) || 0) >= fromMs && (Number(t.start_time_ms) || 0) <= toMs)
      .sort((a, b) => Number(b.start_time_ms) - Number(a.start_time_ms));
  }
  function overlayTrimSelection() {
    if (overlaySelected.size <= OVERLAY_MAX_TRIPS) return;
    const byId = new Map(allTrips.map(t => [t.id, t]));
    const sorted = Array.from(overlaySelected).sort((a, b) => {
      const ta = (byId.get(a) && byId.get(a).start_time_ms) || 0;
      const tb = (byId.get(b) && byId.get(b).start_time_ms) || 0;
      return tb - ta;
    });
    overlaySelected = new Set(sorted.slice(0, OVERLAY_MAX_TRIPS));
  }
  function overlayUpdateSummary(list) {
    const seen = new Set();
    for (const t of (list || allTrips)) if (overlaySelected.has(t.id)) seen.add(t.id);
    for (const id of overlaySelected) seen.add(id);
    let pts = 0;
    for (const t of allTrips) {
      if (overlaySelected.has(t.id)) pts += Math.max(0, Number(t.point_count) || 0);
    }
    $("ovSelectedCount").textContent = String(seen.size);
    $("ovPointEstimate").textContent = pts >= 10000 ? (pts / 10000).toFixed(1) + " 万" : String(pts);
    $("ovSubmit").disabled = seen.size === 0 || overlayLoading;
    $("ovHint").textContent = seen.size > OVERLAY_MAX_TRIPS
      ? "（超出 200 条上限，叠加时取最近 200 条）"
      : (pts > OVERLAY_MAX_POINTS ? "（将自动降采样至 ≤3 万点）" : "");
  }
  function renderOverlayList() {
    const list = overlayFilteredTrips();
    const html = [];
    let lastDay = "";
    for (const t of list) {
      const hasPts = (Number(t.point_count) || 0) > 0;
      const day = fmtDateKey(t.start_time_ms);
      if (day !== lastDay) {
        const dayCount = list.filter(x => fmtDateKey(x.start_time_ms) === day).length;
        html.push(
          '<div class="ov-day-head"><span>' + escHtml(fmtDayTitle(t.start_time_ms)) + " · " + escHtml(day) +
          '</span><span>' + dayCount + ' 趟</span></div>'
        );
        lastDay = day;
      }
      const checked = overlaySelected.has(t.id);
      const names = tripDisplayNames(t);
      const dist = (Number(t.distance_km) || 0).toFixed(1);
      html.push(
        '<div class="ov-row' + (checked ? " checked" : "") + (hasPts ? "" : " disabled") + '" data-tid="' + t.id + '">' +
          '<input type="checkbox" data-tid="' + t.id + '"' + (checked ? " checked" : "") + (hasPts ? "" : " disabled") + " />" +
          '<span class="ov-row-time">' + fmtHHMM(t.start_time_ms) + "</span>" +
          '<span class="ov-row-route">' + escHtml(names.s + " → " + names.e) + "</span>" +
          '<span class="ov-row-dist">' + dist + " km · " + (Number(t.point_count) || 0) + " 点</span>" +
        "</div>"
      );
    }
    $("ovList").innerHTML = html.join("") || '<div class="ov-empty">当前时间区间没有行程记录</div>';
    overlayUpdateSummary(list);
  }
  function openOverlayModal() {
    let minMs = Infinity, maxMs = 0;
    for (const t of allTrips) {
      const ms = Number(t.start_time_ms) || 0;
      if (ms > 0) { if (ms < minMs) minMs = ms; if (ms > maxMs) maxMs = ms; }
    }
    if (!isFinite(minMs)) { minMs = Date.now() - 90 * 86400000; maxMs = Date.now(); }
    const minDate = overlayDateKey(minMs);
    $("ovDateFrom").dataset.minDate = minDate;
    $("ovDateFrom").value = minDate;
    $("ovDateTo").value = overlayDateKey(maxMs);
    document.querySelectorAll("#ovQuickRange button").forEach(b => {
      b.classList.toggle("on", b.getAttribute("data-days") === "0");
    });
    $("ovProgress").classList.remove("show");
    $("ovCancelBtn").style.display = "none";
    renderOverlayList();
    $("overlayModal").classList.add("open");
  }
  function closeOverlayModal() {
    overlayCancel = true;
    overlayRequestGen++;
    overlayLoading = false;
    $("ovCancelBtn").style.display = "none";
    $("ovProgress").classList.remove("show");
    $("overlayModal").classList.remove("open");
    overlayUpdateSummary(overlayFilteredTrips());
  }
  function showOverlayProgress(done, total, points, text, finished) {
    const pct = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
    $("ovProgress").classList.add("show");
    $("ovProgressText").textContent = text + "（" + done + "/" + total + " 条 · " + Number(points).toLocaleString("zh-CN") + " 点）";
    $("ovProgressPct").textContent = finished ? "完成" : pct + "%";
    $("ovProgressFill").style.width = (finished ? 100 : Math.max(4, pct)) + "%";
  }
  async function runOverlay() {
    const chosen = allTrips
      .filter(t => overlaySelected.has(t.id))
      .sort((a, b) => Number(b.start_time_ms) - Number(a.start_time_ms))
      .slice(0, OVERLAY_MAX_TRIPS)
      .map(t => t.id);
    if (!chosen.length) return;
    const gen = ++overlayRequestGen;
    overlayCancel = false;
    overlayLoading = true;
    $("ovSubmit").disabled = true;
    $("ovCancelBtn").style.display = "inline-flex";
    const results = [];
    let accPoints = 0;
    try {
      for (let i = 0; i < chosen.length && accPoints < OVERLAY_MAX_POINTS; i += OVERLAY_BATCH_TRIPS) {
        if (overlayCancel || gen !== overlayRequestGen) return;
        const batch = chosen.slice(i, i + OVERLAY_BATCH_TRIPS);
        const need = batch.filter(id => !overlayPointCache.has(id));
        if (need.length) {
          const budget = Math.min(OVERLAY_MAX_POINTS, OVERLAY_MAX_POINTS - accPoints);
          showOverlayProgress(i, chosen.length, accPoints, "正在从魔搭数据库读取轨迹...");
          const res = await apiFetch("./api/tracks/overlay", {
            method: "POST",
            json: { trip_ids: need, max_points: budget }
          });
          if (overlayCancel || gen !== overlayRequestGen) return;
          for (const tr of ((res && res.trips) || [])) {
            overlayPointCache.set(tr.trip_id, tr.points || []);
          }
        }
        let batchPts = 0;
        for (const id of batch) {
          const pts = overlayPointCache.get(id) || [];
          batchPts += pts.length;
          results.push({ trip_id: id, points: pts });
        }
        accPoints += batchPts;
        showOverlayProgress(Math.min(chosen.length, i + batch.length), chosen.length, accPoints, "正在从魔搭数据库读取轨迹...");
        await new Promise(r => setTimeout(r, 0));
      }
      if (overlayCancel || gen !== overlayRequestGen) return;
      showOverlayProgress(chosen.length, chosen.length, accPoints, "正在渲染叠加轨迹...");
      await new Promise(r => setTimeout(r, 30));
      if (overlayCancel || gen !== overlayRequestGen) return;
      overlayTripsData = results;
      overlayActive = true;
      stopPlayback();
      currentPoints = [];
      BASE_X.length = 0; BASE_Y.length = 0; SEG_COLORS.length = 0;
      SEG_C1X.length = 0; SEG_C1Y.length = 0; SEG_C2X.length = 0; SEG_C2Y.length = 0;
      $("playbackDock").classList.add("hidden");
      $("mapToast").style.display = accPoints > 0 ? "none" : "block";
      if (accPoints === 0) $("mapToast").textContent = "所选行程暂无轨迹坐标点";
      $("btnOverlay").classList.add("active");
      overlayRequestGen++;
      overlayLoading = false;
      $("ovCancelBtn").style.display = "none";
      $("ovProgress").classList.remove("show");
      $("ovSubmit").disabled = false;
      $("overlayModal").classList.remove("open");
      fitOverlayBounds();
      return;
    } catch (err) {
      if (gen === overlayRequestGen) {
        $("ovProgressText").textContent = "加载失败：" + err.message;
        $("ovProgressPct").textContent = "失败";
        $("ovProgressFill").style.width = "100%";
      }
    } finally {
      if (gen === overlayRequestGen) {
        overlayLoading = false;
        $("ovCancelBtn").style.display = "none";
        $("ovSubmit").disabled = false;
        overlayUpdateSummary(overlayFilteredTrips());
      }
    }
  }
  function exitOverlayMode() {
    if (!overlayActive && !overlayTripsData) return;
    overlayActive = false;
    overlayTripsData = null;
    $("btnOverlay").classList.remove("active");
    renderMap();
  }
  function fitOverlayBounds() {
    if (!overlayTripsData || !overlayTripsData.length) { renderMap(); return; }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const tr of overlayTripsData) {
      for (const p of (tr.points || [])) {
        const bx = lon2bx(p[1]), by = lat2by(p[0]);
        if (bx < minX) minX = bx;
        if (bx > maxX) maxX = bx;
        if (by < minY) minY = by;
        if (by > maxY) maxY = by;
      }
    }
    if (!isFinite(minX)) { renderMap(); return; }
    centerLon = bx2lon((minX + maxX) * 0.5);
    centerLat = by2lat((minY + maxY) * 0.5);
    const spanX = Math.max(1e-6, maxX - minX);
    const spanY = Math.max(1e-6, maxY - minY);
    const padW = Math.max(120, (viewW - 310) * 0.72);
    const padH = Math.max(120, (viewH - 110) * 0.70);
    zoom = Math.max(4, Math.min(16.6, Math.min(Math.log2(padW / spanX), Math.log2(padH / spanY))));
    renderMap();
  }
  // 多轨迹叠加：每条轨迹沿用单次行程同款向心 Catmull-Rom + 路口圆角贝塞尔平滑与车速 5 档着色
  function drawOverlayTracks(sx, sy) {
    const trips = overlayTripsData || [];
    ctx.save();
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    const railW = Math.max(5.3, Math.min(7.0, 5.8 + (zoom - 10) * 0.15));
    const coreW = Math.max(3.4, Math.min(4.8, 4.0 + (zoom - 10) * 0.12));

    for (const tr of trips) {
      const pts = tr.points || [];
      if (pts.length < 2) continue;
      const X = new Array(pts.length), Y = new Array(pts.length), COLORS = new Array(pts.length);
      for (let i = 0; i < pts.length; i++) {
        X[i] = lon2bx(Number(pts[i][1]));
        Y[i] = lat2by(Number(pts[i][0]));
        COLORS[i] = speedColor(Number(pts[i][2]) || 0);
      }
      const c = computeSplineControls(X, Y, Number(pts[0][0]) || 30.0);
      if (!c.c1x.length) continue;

      // 深色外描边底衬（与单次行程一致，略细以适配多轨迹叠加）
      ctx.globalAlpha = 0.60;
      ctx.lineWidth = railW;
      ctx.strokeStyle = (mapDark || mapSatellite) ? "rgba(0,0,0,0.55)" : "rgba(25,40,30,0.30)";
      ctx.beginPath();
      ctx.moveTo(sx(X[0]), sy(Y[0]));
      for (let i = 0; i < c.c1x.length; i++) {
        ctx.bezierCurveTo(
          sx(c.c1x[i]), sy(c.c1y[i]),
          sx(c.c2x[i]), sy(c.c2y[i]),
          sx(X[i + 1]), sy(Y[i + 1])
        );
      }
      ctx.stroke();

      // 按真实车速平滑分段着色（相邻同色段合并绘制）
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = coreW;
      let i = 1;
      while (i < pts.length) {
        const batchColor = COLORS[i];
        ctx.beginPath();
        ctx.moveTo(sx(X[i - 1]), sy(Y[i - 1]));
        while (i < pts.length && COLORS[i] === batchColor) {
          const seg = i - 1;
          ctx.bezierCurveTo(
            sx(c.c1x[seg]), sy(c.c1y[seg]),
            sx(c.c2x[seg]), sy(c.c2y[seg]),
            sx(X[i]), sy(Y[i])
          );
          i++;
        }
        ctx.strokeStyle = batchColor;
        ctx.stroke();
      }
    }

    let totalPts = 0;
    for (const tr of trips) totalPts += (tr.points || []).length;
    const label = "轨迹叠加 · " + trips.length + " 条行程 · " +
      totalPts.toLocaleString("zh-CN") + " 点（按车速着色，点击左侧单次行程退出）";
    ctx.globalAlpha = 1;
    ctx.font = "600 12px -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif";
    const tw = ctx.measureText(label).width;
    const bx = 16, by = 16, bw = tw + 24, bh = 30;
    ctx.fillStyle = (mapDark || mapSatellite) ? "rgba(20,26,35,0.92)" : "rgba(255,255,255,0.94)";
    ctx.strokeStyle = (mapDark || mapSatellite) ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 8);
    else ctx.rect(bx, by, bw, bh);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = (mapDark || mapSatellite) ? "#e2e8f0" : "#0f172a";
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillText(label, bx + 12, by + bh / 2);
    ctx.restore();
  }
  $("btnOverlay").addEventListener("click", openOverlayModal);
  $("ovDateFrom").addEventListener("change", renderOverlayList);
  $("ovDateTo").addEventListener("change", renderOverlayList);
  $("ovQuickRange").addEventListener("click", function(ev) {
    const btn = ev.target.closest("button");
    if (!btn) return;
    const days = Number(btn.getAttribute("data-days")) || 0;
    document.querySelectorAll("#ovQuickRange button").forEach(b => b.classList.toggle("on", b === btn));
    $("ovDateFrom").value = days ? overlayDateKey(Date.now() - days * 86400000) : ($("ovDateFrom").dataset.minDate || "");
    $("ovDateTo").value = overlayDateKey(Date.now());
    renderOverlayList();
  });
  $("ovSelectAll").addEventListener("click", function() {
    for (const t of overlayFilteredTrips()) {
      if ((Number(t.point_count) || 0) > 0) overlaySelected.add(t.id);
    }
    overlayTrimSelection();
    renderOverlayList();
  });
  $("ovClearAll").addEventListener("click", function() {
    overlaySelected.clear();
    renderOverlayList();
  });
  $("ovList").addEventListener("click", function(ev) {
    const row = ev.target.closest(".ov-row");
    if (!row || row.classList.contains("disabled")) return;
    const tid = Number(row.getAttribute("data-tid"));
    if (!tid) return;
    const cb = row.querySelector('input[type="checkbox"]');
    if (!cb) return;
    if (ev.target !== cb) cb.checked = !cb.checked;
    if (cb.checked) overlaySelected.add(tid);
    else overlaySelected.delete(tid);
    overlayTrimSelection();
    renderOverlayList();
  });
  $("ovSubmit").addEventListener("click", runOverlay);
  $("ovCancelBtn").addEventListener("click", function() {
    overlayCancel = true;
    overlayRequestGen++;
    overlayLoading = false;
    $("ovCancelBtn").style.display = "none";
    $("ovProgressText").textContent = "已取消加载";
    $("ovProgressPct").textContent = "已取消";
    $("ovSubmit").disabled = false;
  });

  $("admRefresh").addEventListener("click", async () => {
    const st = await apiFetch("./api/status");
    statusData = st;
    if (st && st.live_vehicle !== undefined) liveVehicleData = st.live_vehicle;
    renderTopBar();
    $("admOutput").textContent = JSON.stringify(redactStatusForAdminDisplay(st), null, 2);
  });
  $("admPollOnce").addEventListener("click", async () => {
    $("admOutput").textContent = "正在立即采样一次...";
    const r = await apiFetch("./api/poll/once", { method: "POST", json: {} });
    $("admOutput").textContent = JSON.stringify(r, null, 2);
    reloadAllData(false);
  });
  $("admPause").addEventListener("click", async () => {
    const r = await apiFetch("./api/poller/control", { method: "POST", json: { paused: true } });
    $("admOutput").textContent = JSON.stringify(r, null, 2);
    reloadAllData(false);
  });
  $("admResume").addEventListener("click", async () => {
    const r = await apiFetch("./api/poller/control", { method: "POST", json: { paused: false } });
    $("admOutput").textContent = JSON.stringify(r, null, 2);
    reloadAllData(false);
  });
  $("admClearAuth").addEventListener("click", async () => {
    if (!window.confirm("确定清空云端已保存的零跑账号登录凭据吗？")) return;
    const r = await apiFetch("./api/session/clear", { method: "POST", json: {} });
    liveVehicleData = null;
    liveVehicleFocusPin = null;
    $("admOutput").textContent = JSON.stringify(r, null, 2);
    reloadAllData(false);
  });
  $("admImportBtn").addEventListener("click", async () => {
    const raw = $("admRawAuth").value.trim();
    if (!raw) { $("admOutput").textContent = "请先粘贴零跑凭据"; return; }
    $("admOutput").textContent = "正在导入并验证凭据...";
    try {
      const r = await apiFetch("./api/session/import", {
        method: "POST",
        json: { raw_auth: raw, phone: $("admPhone").value.trim(), vin: $("admVin").value.trim() }
      });
      $("admRawAuth").value = "";
      $("admOutput").textContent = JSON.stringify(r, null, 2);
      reloadAllData(true);
    } catch (err) {
      $("admOutput").textContent = "导入失败：" + err.message;
    }
  });

  // 已登录会话（服务端签名 Cookie 或本机已保存密钥）刷新时 0ms 直进主工作台，彻底消除密码页闪现
  const serverPreAuthed = $("appShell").getAttribute("data-preauthed") === "1";
  const saved = readSavedSecret();
  rememberSessionPref = readRememberPref();
  if (serverPreAuthed || (saved && saved.length >= 8)) {
    cookieSessionActive = serverPreAuthed;
    if (saved && saved.length >= 8) {
      apiSecret = saved;
    }
    enterWorkspaceImmediate();
    reloadAllData(true);
  }
})();
</script>
</body>
</html>
"""


def render_official_stats_html(pre_authenticated: bool = False) -> str:
    """官方云日/周/月统计与官方充电记录只读工作台（仅完整日，今天不呈现）。"""
    _unlock_display = "none" if pre_authenticated else "flex"
    _main_display = "block" if pre_authenticated else "none"
    return """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>官方统计 · 魔搭工作台</title>
<style>
  :root {
    --bg-root:#0f1318; --bg-header:#141920; --bg-card:rgba(24,30,38,.94);
    --bg-inset:rgba(255,255,255,.055); --bg-hover:rgba(255,255,255,.075);
    --border-soft:rgba(255,255,255,.09); --border-strong:rgba(255,255,255,.16);
    --text-main:#f0f3f6; --text-sub:#8b95a5; --text-muted:#5e6775;
    --accent-green:#00c853; --accent-warn:#f59e0b; --accent-red:#ef4444;
    --c-drive:#00c853; --c-ac:#38bdf8; --c-other:#f59e0b;
    --c-km:#4ade80; --c-kwh:#38bdf8; --c-eff:#f59e0b;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:var(--bg-root);color:var(--text-main);height:100vh;overflow:hidden;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
  button,input{font-family:inherit;color:inherit}
  .topbar{min-height:50px;background:var(--bg-header);border-bottom:1px solid var(--border-soft);
    display:flex;align-items:center;justify-content:space-between;padding:6px 16px;gap:12px}
  .brand-left{display:flex;align-items:center;gap:10px}
  .status-dot{width:9px;height:9px;border-radius:50%;background:var(--accent-green);box-shadow:0 0 8px rgba(0,200,83,.75)}
  .brand-name{font-size:15px;font-weight:700}
  .role-badge{font-size:11px;padding:2px 8px;border-radius:999px;background:var(--bg-inset);color:var(--text-sub);border:1px solid var(--border-soft)}
  .top-actions{display:flex;align-items:center;gap:7px}
  .pill-btn{height:30px;padding:0 11px;border-radius:8px;background:var(--bg-inset);border:1px solid var(--border-soft);
    font-size:12px;font-weight:500;cursor:pointer;text-decoration:none;color:var(--text-main)}
  .pill-btn:hover{background:var(--bg-hover);border-color:var(--border-strong)}
  .pill-btn.active{background:rgba(0,200,83,.16);border-color:rgba(0,200,83,.48);color:#4ade80;font-weight:600}
  .wrap{max-width:1440px;margin:0 auto;padding:16px 20px 26px;height:calc(100vh - 50px);overflow-y:auto}
  .toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px}
  .range-picker{display:flex;align-items:center;gap:6px;background:var(--bg-inset);padding:3px 8px;border-radius:9px;border:1px solid var(--border-soft);flex-wrap:wrap}
  .range-picker select,.range-picker input[type=date]{height:26px;border:1px solid var(--border-soft);border-radius:6px;
    background:var(--bg-card);color:var(--text-main);font-size:12px;padding:0 6px;color-scheme:dark}
  .range-picker select{cursor:pointer;min-width:96px}
  .range-picker input[type=date]{width:132px}
  .range-picker .sep{color:var(--text-sub);font-size:11px}
  .range-picker input:disabled{opacity:.45}
  .range-label{font-size:12px;color:var(--text-sub)}
  .lifetime-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:7px}
  .lifetime-note{font-size:11px;color:var(--text-muted);margin-bottom:14px}
  .kpi-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin-bottom:14px}
  .kpi{background:var(--bg-inset);border:1px solid var(--border-soft);border-radius:12px;padding:11px 13px}
  .kpi .lbl{font-size:11px;color:var(--text-sub);margin-bottom:4px}
  .kpi .val{font-size:21px;font-weight:700;font-variant-numeric:tabular-nums}
  .kpi .val small{font-size:11px;font-weight:500;color:var(--text-sub);margin-left:3px}
  .kpi .hint{font-size:10.5px;color:var(--text-muted);margin-top:3px}
  .stack{display:flex;height:7px;border-radius:4px;overflow:hidden;margin-top:7px;background:rgba(255,255,255,.08)}
  .stack i{display:block;height:100%}
  .stack-lbl{font-size:10.5px;color:var(--text-sub);margin-top:5px}
  .panel{background:rgba(255,255,255,.02);border:1px solid var(--border-soft);border-radius:12px;padding:12px 14px;margin-bottom:13px}
  .panel-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px}
  .panel-title{font-size:13px;font-weight:700}
  .legend{display:flex;align-items:center;gap:14px;font-size:11.5px;color:var(--text-sub);flex-wrap:wrap}
  .legend span{display:inline-flex;align-items:center;gap:5px;cursor:pointer;user-select:none}
  .legend span.off{opacity:.35}
  .swatch{width:9px;height:9px;border-radius:2px;display:inline-block}
  .swatch.line{border-radius:50%}
  #chartWrap{position:relative}
  #chart{width:100%;height:210px;display:block}
  .hover-tip{position:absolute;pointer-events:none;top:4px;left:0;transform:translateX(-50%);
    background:#0d1117;border:1px solid var(--border-strong);border-radius:8px;padding:6px 10px;font-size:11.5px;
    white-space:nowrap;display:none;z-index:5;font-variant-numeric:tabular-nums}
  .sub-tabs{display:flex;gap:4px}
  .sub-tab{height:26px;padding:0 10px;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--text-sub);font-size:11.5px;cursor:pointer}
  .sub-tab.active{background:var(--bg-inset);border-color:var(--border-soft);color:var(--text-main);font-weight:600}
  .data-table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}
  .data-table th{text-align:left;padding:8px 9px;color:var(--text-sub);border-bottom:1px solid var(--border-strong);font-weight:600;white-space:nowrap}
  .data-table td{padding:7px 9px;border-bottom:1px solid var(--border-soft);white-space:nowrap}
  .data-table tr.missing td{color:var(--text-muted);opacity:.55}
  .data-table .num{text-align:right}
  .badge{display:inline-block;padding:1px 7px;border-radius:999px;font-size:10.5px}
  .badge.ok{background:rgba(0,200,83,.14);color:#4ade80}
  .badge.warn{background:rgba(245,158,11,.14);color:#f59e0b}
  .tag-fast{color:#f59e0b;font-weight:600}
  .tag-slow{color:#38bdf8;font-weight:600}
  .delta.ok{color:#4ade80}.delta.warn{color:#f59e0b}
  .charge-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:10px}
  .charge-kpi{background:var(--bg-inset);border:1px solid var(--border-soft);border-radius:10px;padding:9px 12px}
  .charge-kpi .lbl{font-size:11px;color:var(--text-sub)}
  .charge-kpi .val{font-size:19px;font-weight:700;margin-top:3px;font-variant-numeric:tabular-nums}
  .charge-kpi .val small{font-size:11px;color:var(--text-sub);font-weight:500;margin-left:3px}
  .status-bar{display:flex;align-items:center;gap:16px;flex-wrap:wrap;font-size:11.5px;color:var(--text-sub);
    background:var(--bg-inset);border:1px solid var(--border-soft);border-radius:10px;padding:9px 12px}
  .dot-ok{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--accent-green);margin-right:5px}
  .unlock-backdrop{position:fixed;inset:0;z-index:100;background:var(--bg-root);display:__UNLOCK_DISPLAY__;
    align-items:center;justify-content:center}
  .unlock-box{width:340px;background:var(--bg-card);border:1px solid var(--border-strong);border-radius:16px;padding:24px}
  .unlock-box h3{font-size:16px;margin-bottom:8px}
  .unlock-box p{font-size:12px;color:var(--text-sub);margin-bottom:14px;line-height:1.6}
  .unlock-box input{width:100%;height:36px;border-radius:8px;border:1px solid var(--border-strong);
    background:var(--bg-inset);padding:0 10px;font-size:13px;margin-bottom:10px}
  .unlock-box button{width:100%;height:36px;border-radius:8px;border:1px solid rgba(0,200,83,.5);
    background:rgba(0,200,83,.18);color:#4ade80;font-size:13px;font-weight:600;cursor:pointer}
  .unlock-err{font-size:11.5px;color:var(--accent-red);margin-top:8px;min-height:16px}
  .toast{position:fixed;bottom:18px;right:18px;z-index:150;background:#1d2530;border:1px solid var(--border-strong);
    border-radius:9px;padding:9px 14px;font-size:12px;display:none;box-shadow:0 8px 28px rgba(0,0,0,.5)}
  @media(max-width:1000px){.kpi-grid,.charge-kpis,.lifetime-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style>
</head>
<body>
<div class="unlock-backdrop" id="unlockBox">
  <div class="unlock-box">
    <h3>官方统计 · 解锁</h3>
    <p>输入魔搭管理密码（API_SECRET）以查看官方完整日统计与官方充电记录。</p>
    <input id="secretInput" type="password" placeholder="API_SECRET" autocomplete="current-password"/>
    <button id="unlockBtn" type="button">解锁</button>
    <div class="unlock-err" id="unlockErr"></div>
  </div>
</div>
<header class="topbar">
  <div class="brand-left"><span class="status-dot"></span><span class="brand-name">官方统计</span>
    <span class="role-badge">零跑官方云 · 仅完整日</span></div>
  <div class="top-actions">
    <a class="pill-btn" href="./">返回行程工作台</a>
    <button class="pill-btn" id="refreshBtn" type="button">刷新</button>
  </div>
</header>
<div class="wrap" id="mainWrap" style="display:__MAIN_DISPLAY__">
  <div class="toolbar">
    <div class="range-picker" id="rangePicker">
      <select id="quickRange" aria-label="快捷区间">
        <option value="thisWeek">本周</option>
        <option value="lastWeek">上周</option>
        <option value="lastMonth">上月</option>
        <option value="recent30">近 30 天</option>
        <option value="recent60">近 60 天</option>
        <option value="recent90">近 90 天</option>
        <option value="custom">自定义区间</option>
      </select>
      <input id="startDate" type="date" aria-label="开始日期"/>
      <span class="sep">至</span>
      <input id="endDate" type="date" aria-label="结束日期"/>
    </div>
    <span class="range-label" id="rangeLabel">加载中...</span>
  </div>
  <div class="lifetime-grid" id="lifetimeGrid"></div>
  <div class="lifetime-note" id="lifetimeNote"></div>
  <div class="kpi-grid" id="kpiGrid"></div>
  <div class="panel">
    <div class="panel-head">
      <span class="panel-title">每日里程与能耗（官方完整日）</span>
      <div class="legend" id="legend">
        <span data-k="km"><i class="swatch" style="background:var(--c-km)"></i>里程 km</span>
        <span data-k="kwh"><i class="swatch line" style="background:var(--c-kwh)"></i>耗电 kWh</span>
        <span data-k="eff"><i class="swatch line" style="background:var(--c-eff)"></i>百公里 kWh</span>
      </div>
    </div>
    <div id="chartWrap"><svg id="chart" viewBox="0 0 1100 210" preserveAspectRatio="none"></svg>
      <div class="hover-tip" id="hoverTip"></div></div>
  </div>
  <div class="panel">
    <div class="panel-head"><span class="panel-title">数据明细</span>
      <div class="sub-tabs" id="subTabs">
        <button class="sub-tab active" data-v="daily" type="button">日级明细</button>
        <button class="sub-tab" data-v="period" type="button">周 / 月汇总</button>
        <button class="sub-tab" data-v="charges" type="button">官方充电记录</button>
      </div>
    </div>
    <div id="tableArea"></div>
  </div>
  <div class="status-bar" id="statusBar"></div>
</div>
<div class="toast" id="toast"></div>
<script>
const HEADERS = { "X-Tracker-Requested-With": "LeapAutoWeb" };
let STATS = null, CHARGES = null;
let curRange = null, curView = "daily", curRows = [], hoverIdx = -1;
const shown = { km: true, kwh: true, eff: true };
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const n2 = v => Number(v || 0).toFixed(2), n1 = v => Number(v || 0).toFixed(1);
function dayCn(ts) {
  if (!ts) return "尚未同步";
  const d = new Date(ts + 8 * 3600000);
  return d.toISOString().slice(0,16).replace("T"," ");
}
function msToLocal(ms) {
  if (!ms) return "--";
  return new Date(Number(ms) + 8 * 3600000).toISOString().slice(0,16).replace("T"," ");
}
function fmtDurMin(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  const h = Math.floor(m / 60), rest = m % 60;
  return h > 0 ? (h + "小时" + rest + "分钟") : (rest + "分钟");
}
function addDays(day, n) { const d = new Date(day + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0,10); }
function toast(msg) { $("toast").textContent = msg; $("toast").style.display = "block"; setTimeout(() => $("toast").style.display = "none", 2800); }
async function api(path, opts) {
  const r = await fetch(path, Object.assign({ headers: HEADERS, cache: "no-store" }, opts || {}));
  if (r.status === 401) {
    $("unlockBox").style.display = "flex";
    $("mainWrap").style.display = "none";
    throw new Error("请先解锁");
  }
  const body = await r.json();
  if (!r.ok) throw new Error(body.detail || ("HTTP " + r.status));
  return body;
}
async function loadAll() {
  try {
    const [s, c] = await Promise.all([api("./api/official-stats"), api("./api/official-charges?limit=500")]);
    STATS = s; CHARGES = c;
    $("unlockBox").style.display = "none";
    $("mainWrap").style.display = "block";
    initRange();
    render();
  } catch (e) {
    if ($("unlockBox").style.display !== "flex") toast("加载失败：" + e.message);
  }
}
function initRange() {
  const yesterday = addDays(STATS.today, -1);
  $("startDate").max = yesterday; $("endDate").max = yesterday;
  const tw = (STATS.periods || {}).thisWeek;
  // 周一等本周尚无完整日时，默认展示上一个完整周，避免只显示昨天或空区间
  applyQuick(tw && tw.start === yesterday ? "lastWeek" : "thisWeek", false);
}
function applyQuick(key, rerender = true) {
  if (key === "custom") { $("quickRange").value = "custom"; return; }
  const cfg = (STATS.periods || {})[key]; if (!cfg) return;
  const yesterday = addDays(STATS.today, -1);
  const end = cfg.end > yesterday ? yesterday : cfg.end;
  let start = cfg.start > yesterday ? yesterday : cfg.start;
  if (start > end) start = end;
  $("quickRange").value = key;
  $("startDate").value = start; $("endDate").value = end;
  curRange = { start, end, label: cfg.label };
  hoverIdx = -1;
  if (rerender && STATS) render();
}
function applyCustom() {
  if (!STATS) return;
  let a = $("startDate").value, b = $("endDate").value;
  const yesterday = addDays(STATS.today, -1);
  if (!a || !b) { toast("请选择起止日期"); return; }
  let adjusted = false;
  if (a > yesterday) { a = yesterday; $("startDate").value = a; adjusted = true; }
  if (b > yesterday) { b = yesterday; $("endDate").value = b; adjusted = true; }
  if (a > b) { b = a; $("endDate").value = b; adjusted = true; }
  if (adjusted) toast("已校正为不超过昨天且开始日期不晚于结束日期");
  $("quickRange").value = "custom";
  curRange = { start: a, end: b, label: a + " ~ " + b };
  hoverIdx = -1;
  render();
}
function buildRows() {
  const cfg = curRange, today = STATS.today;
  if (!cfg) return [];
  const byDay = new Map((STATS.daily || []).map(r => [r.day, r]));
  const rows = [];
  const days = Math.min(366, Math.round((new Date(cfg.end + "T00:00:00Z") - new Date(cfg.start + "T00:00:00Z")) / 86400000) + 1);
  for (let i = 0; i < days; i++) {
    const day = addDays(cfg.start, i);
    const r = byDay.get(day);
    if (day >= today) { rows.push({ day, future: true }); continue; }
    if (!r) { rows.push({ day, missing: true }); continue; }
    rows.push(Object.assign({ missing: false, future: false }, r));
  }
  return rows;
}
function renderLifetime() {
  const s = STATS.summary || {};
  const rank = s.rank_percentile
    ? esc(s.rank_percentile) + (s.rank_efficiency != null ? " · " + n1(s.rank_efficiency) + " kWh" : "")
    : "--";
  $("lifetimeGrid").innerHTML = `
    <div class="kpi"><div class="lbl">累计里程</div><div class="val">${s.total_km == null ? "--" : n1(s.total_km)}<small>km</small></div><div class="hint">官方车辆总里程</div></div>
    <div class="kpi"><div class="lbl">累计能耗</div><div class="val">${s.total_kwh == null ? "--" : n1(s.total_kwh)}<small>kWh</small></div><div class="hint">官方累计耗电</div></div>
    <div class="kpi"><div class="lbl">累计天数</div><div class="val">${s.delivery_days == null ? "--" : n1(s.delivery_days)}<small>天</small></div><div class="hint">交付以来</div></div>
    <div class="kpi"><div class="lbl">近 6 周能耗排名</div><div class="val" style="font-size:17px">${rank}</div><div class="hint">${s.rank_percentile ? "超过车主比例" : "暂未采集"}${s.fuel_average != null ? " · 增程油耗 " + n1(s.fuel_average) : ""}</div></div>`;
  $("lifetimeNote").textContent = s.updated_at_ms
    ? "数据更新时间：" + msToLocal(s.updated_at_ms) + "（北京时间）· 每日 05:00 自动采集一次"
    : "数据更新时间：尚未采集（每日 05:00 自动采集一次）";
}
function render() {
  renderLifetime();
  curRows = buildRows();
  const cfg = curRange || { label: "加载中" };
  const valid = curRows.filter(r => !r.missing && !r.future && r.status === "ok");
  const sum = (arr, k) => arr.reduce((a, r) => a + Number(r[k] || 0), 0);
  const km = sum(valid, "mileage_km"), kwh = sum(valid, "energy_kwh");
  const dr = sum(valid, "drive_ec"), ac = sum(valid, "ac_ec"), ot = sum(valid, "other_ec");
  const eff = km > 0 ? kwh / km * 100 : 0;
  $("rangeLabel").textContent = cfg.label + " · 北京时间（今天 " + STATS.today + " 未结束不呈现）";
  const drP = kwh > 0 ? dr / kwh * 100 : 0, acP = kwh > 0 ? ac / kwh * 100 : 0, otP = kwh > 0 ? ot / kwh * 100 : 0;
  $("kpiGrid").innerHTML = `
    <div class="kpi"><div class="lbl">本期里程</div><div class="val">${n1(km)}<small>km</small></div><div class="hint">官方日明细累加</div></div>
    <div class="kpi"><div class="lbl">本期耗电</div><div class="val">${n1(kwh)}<small>kWh</small></div><div class="hint">行车 + 空调 + 其他</div></div>
    <div class="kpi"><div class="lbl">百公里能耗</div><div class="val">${n1(eff)}<small>kWh</small></div><div class="hint">耗电 ÷ 里程 × 100</div></div>
    <div class="kpi"><div class="lbl">能耗构成</div><div class="val" style="font-size:12.5px;font-weight:600">行车 ${drP.toFixed(0)}% · 空调 ${acP.toFixed(0)}% · 其他 ${otP.toFixed(0)}%</div>
      <div class="stack"><i style="width:${drP}%;background:var(--c-drive)"></i><i style="width:${acP}%;background:var(--c-ac)"></i><i style="width:${otP}%;background:var(--c-other)"></i></div>
      <div class="stack-lbl">${n1(dr)} / ${n1(ac)} / ${n1(ot)} kWh</div></div>
    <div class="kpi"><div class="lbl">官方完整日</div><div class="val">${valid.length}<small>/ ${curRows.filter(r=>!r.future).length} 天</small></div><div class="hint">今天不计入</div></div>`;
  drawChart(); drawTable(); drawStatus();
}
function drawChart() {
  const svg = $("chart"), W = 1100, H = 210, L = 46, R = 46, T = 14, B = 30;
  const pw = W - L - R, ph = H - T - B, rows = curRows;
  const maxKm = Math.max(1, ...rows.map(r => Number(r.mileage_km || 0))) * 1.15;
  const maxKwh = Math.max(1, ...rows.map(r => Number(r.energy_kwh || 0))) * 1.15;
  const maxEff = Math.max(1, ...rows.map(r => Number(r.eff_kwh_per_100km || 0))) * 1.15;
  const step = pw / Math.max(1, rows.length), bw = Math.max(4, Math.min(18, step * 0.48));
  let h = `<line x1="${L}" y1="${T}" x2="${W-R}" y2="${T}" stroke="rgba(255,255,255,.08)"/>
    <line x1="${L}" y1="${T+ph/2}" x2="${W-R}" y2="${T+ph/2}" stroke="rgba(255,255,255,.06)"/>
    <line x1="${L}" y1="${T+ph}" x2="${W-R}" y2="${T+ph}" stroke="rgba(255,255,255,.15)"/>
    <text x="${L-6}" y="${T+4}" text-anchor="end" fill="#8b95a5" font-size="10">${maxKm.toFixed(0)}</text>
    <text x="${L-6}" y="${T+ph}" text-anchor="end" fill="#8b95a5" font-size="10">0</text>
    <text x="${W-R+6}" y="${T+4}" fill="#8b95a5" font-size="10">${maxKwh.toFixed(1)} kWh</text>
    <text x="${W-R+6}" y="${T+ph}" fill="#8b95a5" font-size="10">0</text>`;
  const line = (key, max, color) => {
    if (!shown[key]) return "";
    const pts = rows.map((r, i) => r.missing || r.future || r[key] == null ? null :
      [L + step * (i + .5), T + ph - Number(r[key]) / max * ph]).filter(Boolean);
    if (pts.length < 2) return "";
    return `<polyline fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" points="${pts.map(p=>p.map(v=>v.toFixed(1)).join(",")).join(" ")}"/>`;
  };
  rows.forEach((r, i) => {
    const cx = L + step * (i + .5);
    if (!r.missing && !r.future && shown.km && r.mileage_km != null) {
      const bh = Number(r.mileage_km) / maxKm * ph;
      h += `<rect x="${(cx-bw/2).toFixed(1)}" y="${(T+ph-bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="var(--c-km)" opacity="${hoverIdx===i?0.95:0.62}"/>`;
    }
    if (i % Math.max(1, Math.ceil(rows.length / 10)) === 0 || hoverIdx === i)
      h += `<text x="${cx.toFixed(1)}" y="${H-8}" text-anchor="middle" fill="#8b95a5" font-size="10">${r.day.slice(5)}</text>`;
    if (hoverIdx === i) h += `<line x1="${cx.toFixed(1)}" y1="${T}" x2="${cx.toFixed(1)}" y2="${T+ph}" stroke="rgba(255,255,255,.22)" stroke-dasharray="3,3"/>`;
  });
  h += line("energy_kwh", maxKwh, "var(--c-kwh)") + line("eff_kwh_per_100km", maxEff, "var(--c-eff)");
  svg.innerHTML = h;
  const tip = $("hoverTip");
  if (hoverIdx >= 0 && hoverIdx < rows.length && !rows[hoverIdx].missing && !rows[hoverIdx].future) {
    const r = rows[hoverIdx];
    tip.innerHTML = `<b>${r.day}</b><em>里程 ${n1(r.mileage_km)} km · 耗电 ${n1(r.energy_kwh)} kWh · 百公里 ${n1(r.eff_kwh_per_100km)}</em>`;
    tip.style.display = "block";
    tip.style.left = Math.min(Math.max((L + step*(hoverIdx+.5))/W*100, 18), 82) + "%";
  } else tip.style.display = "none";
}
function drawTable() {
  const area = $("tableArea");
  if (curView === "daily") {
    let h = `<table class="data-table"><thead><tr><th>日期</th><th class="num">里程 km</th><th class="num">总耗电 kWh</th><th class="num">行车</th><th class="num">空调</th><th class="num">其他</th><th class="num">百公里 kWh</th><th>状态</th></tr></thead><tbody>`;
    curRows.slice().reverse().forEach(r => {
      if (r.future) { h += `<tr class="missing"><td>${r.day}（今天）</td><td colspan="7">未结束，不呈现</td></tr>`; return; }
      if (r.missing) { h += `<tr class="missing"><td>${r.day}</td><td colspan="7">官方尚未同步</td></tr>`; return; }
      h += `<tr><td>${r.day}</td><td class="num">${n1(r.mileage_km)}</td><td class="num">${n1(r.energy_kwh)}</td>
        <td class="num">${r.drive_ec == null ? "--" : n1(r.drive_ec)}</td><td class="num">${r.ac_ec == null ? "--" : n1(r.ac_ec)}</td>
        <td class="num">${r.other_ec == null ? "--" : n1(r.other_ec)}</td><td class="num">${r.eff_kwh_per_100km == null ? "--" : n1(r.eff_kwh_per_100km)}</td>
        <td>${r.status === "ok" ? '<span class="badge ok">完整</span>' : '<span class="badge warn">部分</span>'}</td></tr>`;
    });
    area.innerHTML = h + "</tbody></table>";
  } else if (curView === "period") {
    const items = (STATS.period_stats || []).slice().sort((a,b) => (b.period_key).localeCompare(a.period_key));
    let h = `<table class="data-table"><thead><tr><th>周期</th><th>类型</th><th>起止</th><th class="num">天数</th><th class="num">里程 km</th><th class="num">耗电 kWh</th><th class="num">百公里 kWh</th></tr></thead><tbody>`;
    items.forEach(r => {
      h += `<tr><td>${esc(r.period_key)}</td><td>${r.period_type === "week" ? "自然周" : "自然月"}</td>
        <td>${r.start_day} ~ ${r.end_day}</td><td class="num">${r.days_count}</td><td class="num">${n1(r.mileage_km)}</td>
        <td class="num">${n1(r.energy_kwh)}</td><td class="num">${r.avg_kwh_per_100km == null ? "--" : n1(r.avg_kwh_per_100km)}</td></tr>`;
    });
    if (!items.length) h += `<tr><td colspan="7" style="color:var(--text-sub)">暂无官方周期汇总，请点「立即补采」</td></tr>`;
    area.innerHTML = h + "</tbody></table>";
  } else {
    const items = (CHARGES && CHARGES.items) || [];
    const sum = items.reduce((a, c) => a + Number(c.energy_kwh || 0), 0);
    const fast = items.filter(c => c.charge_type === "QUICK").length, slow = items.length - fast;
    const diffCount = items.filter(c => c.delta_kwh != null && Math.abs(c.delta_kwh) >= 0.2).length;
    let h = `<div class="charge-kpis">
      <div class="charge-kpi"><div class="lbl">官方充电次数</div><div class="val">${items.length}<small> 次</small></div></div>
      <div class="charge-kpi"><div class="lbl">官方充入电量</div><div class="val">${n1(sum)}<small> kWh</small></div></div>
      <div class="charge-kpi"><div class="lbl">慢充 / 快充</div><div class="val">${slow}<small> / ${fast} 次</small></div></div>
      <div class="charge-kpi"><div class="lbl">与魔搭账本差异 ≥0.2 kWh</div><div class="val">${diffCount}<small> 次</small></div></div></div>
    <div style="font-size:11px;color:${CHARGES && CHARGES.note ? 'var(--accent-warn)' : 'var(--text-sub)'};margin-bottom:8px">${esc((CHARGES && CHARGES.note) || '官方来源：POST /carownerservice/charge/daily/detail/page（补采窗口近 90 天；起止时间 / 类型 / 充入电量，无充电站名称或地址）；魔搭账本取自 /api/charge-ledger，按时间重叠匹配对账。')}</div>
    <table class="data-table"><thead><tr><th>充电时间</th><th>时长</th><th>类型</th><th class="num">${CHARGES && CHARGES.source === 'ledger_fallback' ? '账本电量 kWh' : '官方电量 kWh'}</th><th class="num">魔搭账本 kWh</th><th class="num">差值</th><th>SOC 变化</th><th>对账</th></tr></thead><tbody>`;
    items.forEach(c => {
      const s = msToLocal(c.start_time_ms), e = msToLocal(c.end_time_ms);
      const dur = Math.max(1, Math.round((c.end_time_ms - c.start_time_ms) / 60000));
      const delta = c.delta_kwh;
      const cls = delta == null || Math.abs(delta) < 0.2 ? "ok" : "warn";
      const soc = (c.soc_start != null || c.soc_end != null) ? `${c.soc_start == null ? "--" : n1(c.soc_start)}% → ${c.soc_end == null ? "--" : n1(c.soc_end)}%` : "--";
      h += `<tr><td>${s} ~ ${e.slice(5)}</td><td>${fmtDurMin(dur)}</td><td class="${c.charge_type === "QUICK" ? "tag-fast" : "tag-slow"}">${c.charge_type === "QUICK" ? "快充" : c.charge_type === "SLOW" ? "慢充" : esc(c.charge_type)}</td>
        <td class="num">${n2(c.energy_kwh)}</td><td class="num">${c.matched_ledger_energy_kwh == null ? "--" : n2(c.matched_ledger_energy_kwh)}</td>
        <td class="num delta ${cls}">${delta == null ? "--" : (delta >= 0 ? "+" : "") + n2(delta)}</td><td>${soc}</td>
        <td>${c.matched ? '<span class="badge ok">已匹配</span>' : '<span class="badge warn">未匹配</span>'}</td></tr>`;
    });
    if (!items.length) h += `<tr><td colspan="8" style="color:var(--text-sub)">暂无官方充电记录，请点「立即补采」</td></tr>`;
    h += "</tbody></table>";
    const pend = (CHARGES && CHARGES.pending) || [];
    if (pend.length) {
      const psum = pend.reduce((a, c) => a + Number(c.energy_kwh || 0), 0);
      h += `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:18px 0 6px;font-size:12px;color:var(--accent-warn)"><b>待官方归档（本地账本）</b><span style="color:var(--text-sub)">${pend.length} 次 · ${n1(psum)} kWh。零跑官方充电记录按日归档，当天结束的充电通常在次日才出现在官方接口，点「立即补采」无法提前；官方归档后会自动并入上表并对账。</span></div>
      <table class="data-table"><thead><tr><th>充电时间</th><th>时长</th><th>类型</th><th class="num">账本电量 kWh</th><th>SOC 变化</th><th>状态</th></tr></thead><tbody>`;
      pend.forEach(c => {
        const s = msToLocal(c.start_time_ms), e = msToLocal(c.end_time_ms);
        const dur = Math.max(1, Math.round((c.end_time_ms - c.start_time_ms) / 60000));
        const soc = (c.soc_start != null || c.soc_end != null) ? `${c.soc_start == null ? "--" : n1(c.soc_start)}% → ${c.soc_end == null ? "--" : n1(c.soc_end)}%` : "--";
        h += `<tr><td>${s} ~ ${e.slice(5)}</td><td>${fmtDurMin(dur)}</td><td class="${c.charge_type === "QUICK" ? "tag-fast" : "tag-slow"}">${c.charge_type === "QUICK" ? "快充" : "慢充"}</td>
          <td class="num">${n2(c.energy_kwh)}</td><td>${soc}</td><td><span class="badge warn">待官方归档</span></td></tr>`;
      });
      h += "</tbody></table>";
    }
    area.innerHTML = h;
  }
}
function drawStatus() {
  const logs = STATS.sync_logs || [], last = logs.find(x => x.status === "ok");
  const fails = logs.filter(x => x.status === "error").length;
  $("statusBar").innerHTML = `<span><i class="dot-ok"></i>最近同步：${dayCn(STATS.last_sync_at_ms)}（北京时间）</span>
    <span>完整日：${(STATS.daily || []).length} 天</span><span>官方充电：${(CHARGES && CHARGES.count) || 0} 条${(CHARGES && CHARGES.pending_count) ? `（另 ${CHARGES.pending_count} 条待官方归档）` : ''}</span>
    <span>最近失败：${fails} 次</span><span>数据源：mileage/energy/detail + getLastweekEC + charge/daily/detail/page</span>
    <button class="pill-btn" id="syncBtn" type="button">立即补采</button>`;
  $("syncBtn").addEventListener("click", async () => {
    $("syncBtn").disabled = true; $("syncBtn").textContent = "补采中...";
    try {
      const r = await api("./api/official-stats/sync", { method: "POST", headers: Object.assign({}, HEADERS, {"Content-Type":"application/json"}), body: JSON.stringify({}) });
      toast("补采完成（" + (r.window_days || 31) + " 天窗口）：完整日 " + r.days_synced + " 天，官方充电 " + r.charges_synced + " 条");
      await loadAll();
    } catch (e) { toast("补采失败：" + e.message); }
    const b = $("syncBtn"); if (b) { b.disabled = false; b.textContent = "立即补采"; }
  });
}
$("quickRange").addEventListener("change", e => applyQuick(e.target.value));
$("startDate").addEventListener("change", applyCustom);
$("endDate").addEventListener("change", applyCustom);
$("subTabs").addEventListener("click", e => {
  const b = e.target.closest(".sub-tab"); if (!b) return;
  document.querySelectorAll(".sub-tab").forEach(x => x.classList.remove("active"));
  b.classList.add("active"); curView = b.dataset.v; if (STATS) drawTable();
});
$("legend").addEventListener("click", e => {
  const s = e.target.closest("span[data-k]"); if (!s) return;
  shown[s.dataset.k] = !shown[s.dataset.k]; s.classList.toggle("off", !shown[s.dataset.k]); drawChart();
});
$("chart").addEventListener("mousemove", e => {
  const rect = e.currentTarget.getBoundingClientRect();
  const x = (e.clientX - rect.left) / rect.width * 1100;
  const step = (1100 - 92) / Math.max(1, curRows.length);
  const idx = Math.floor((x - 46) / step);
  hoverIdx = idx >= 0 && idx < curRows.length ? idx : -1; drawChart();
});
$("chart").addEventListener("mouseleave", () => { hoverIdx = -1; drawChart(); });
$("refreshBtn").addEventListener("click", loadAll);
$("unlockBtn").addEventListener("click", async () => {
  const secret = $("secretInput").value.trim();
  if (secret.length < 8) { $("unlockErr").textContent = "请输入至少 8 位管理密码"; return; }
  $("unlockErr").textContent = "";
  try {
    const r = await fetch("./api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Tracker-Secret": secret },
      body: JSON.stringify({ remember: true })
    });
    if (!r.ok) throw new Error((await r.json()).detail || "密码不正确");
    await loadAll();
  } catch (e) { $("unlockErr").textContent = e.message; }
});
$("secretInput").addEventListener("keydown", e => { if (e.key === "Enter") $("unlockBtn").click(); });
loadAll();
</script>
</body>
</html>
""".replace("__UNLOCK_DISPLAY__", _unlock_display).replace("__MAIN_DISPLAY__", _main_display)

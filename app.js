if (window.self !== window.top) {
    document.body.classList.add('in-iframe');
}

const DEFAULT_SCADA_CONFIG = {
    MQTT_URL:          'wss://da20fee687434cce93e355ebceb7da00.s2.eu.hivemq.cloud:8884/mqtt',
    MQTT_TOPIC:        'scg/cement/environment_monitoring/#',
    MQTT_CONFIG_TOPIC: 'scg/cement/environment_monitoring/config',
    MQTT_USER:         'esp32_sensorMonitor',
    MQTT_PASS:         'Mcl195088',
    SCRIPT_URL:        'https://script.google.com/macros/s/AKfycbx_q_ZFWH1iMhb_UZTEq2Ga-XUyj6P1u_Dw6bchAdSkv_M_OWR_oP9TDRfW_v7Phtei/exec',
    NODE_COUNT:        5,
    STALE_MS:          30000,
    SIREN_INTERVAL:    600,
    DEFAULT_WARN:      85,
    DEFAULT_CRIT:      95,
    FETCH_TIMEOUT:     10000,
    ALARM_SYNC_MS:     30000,
    BASE_MAP_WIDTH:    850,
    DEFAULT_PINS: {
        1: { top: 75, left: 27 },
        2: { top: 57, left: 38 },
        3: { top: 44, left: 52 },
        4: { top: 19, left: 63 },
        5: { top: 10, left: 78 }
    }
};

class ScadaApp {
    constructor(customConfig = null) {
        const externalConfig = customConfig || window.SCADA_CONFIG || {};
        this.config = Object.assign({}, DEFAULT_SCADA_CONFIG, externalConfig, {
            DEFAULT_PINS: Object.assign(
                {},
                DEFAULT_SCADA_CONFIG.DEFAULT_PINS,
                externalConfig.DEFAULT_PINS || {}
            )
        });

        this.refs = {};
        this.state = {
            audioEnabled: false,
            audioCtx: null,
            alarmInterval: null,
            staleCheckTimer: null,
            mqttConnected: false,
            lastSeenByNode: {},
            stale: true,
            acknowledged: new Set(),
            chart: null,
            chartData: [],
            chartDataByNode: {},
            fetchingChart: false,
            activeNode: 1,
            pending: null,
            lastData: null,
            rafId: null,
            criticalActive: false,
            mapZoom: 1,
            saveAlarmTimer: null,
            syncingAlarm: false,
            syncingPins: false,
            pendingConfigUntil: 0,
            configVersion: 0,
            offsets: [0, 0, 0, 0, 0, 0],
            editPinMode: false,
            pins: {},
            node1Ip: null,
            node2Ip: null
        };

        this.init();
    }

    init() {
        this.cacheRefs();
        this.loadPinPositions();
        this.fetchPinsFromSheet(true);
        this.setupFitAndScale();
        this.setupMapZoom();
        this.setupPinDrag();
        this.setupBadgeKeyboard();
        this.setupModalDismiss();
        this.setupAlarmLimits();
        this.setupMQTT();
    }

    cacheRefs() {
        this.refs.status           = document.getElementById('connection-status');
        this.refs.btnAudio         = document.getElementById('btn-audio');
        this.refs.btnEditPin       = document.getElementById('btn-edit-pin');
        this.refs.btnSavePins      = document.getElementById('btn-save-pins');
        this.refs.btnOtaNode1      = document.getElementById('btn-ota-node1');
        this.refs.btnOtaNode2      = document.getElementById('btn-ota-node2');
        this.refs.ipNode1          = document.getElementById('ip-node1');
        this.refs.ipNode2          = document.getElementById('ip-node2');
        this.refs.pinCoordBar      = document.getElementById('pin-coord-bar');
        this.refs.pinCoordReadout  = document.getElementById('pin-coord-readout');
        this.refs.limitWarn        = document.getElementById('limit-warn');
        this.refs.limitCrit        = document.getElementById('limit-crit');
        this.refs.alarmSyncStatus  = document.getElementById('alarm-sync-status');
        this.refs.calibPanel       = document.getElementById('calib-panel');
        this.refs.mapViewport      = document.getElementById('map-viewport');
        this.refs.mapContainer     = document.getElementById('map-container');
        this.refs.mapScroll        = document.getElementById('map-scroll-wrapper');
        this.refs.mapImg           = document.getElementById('plant-map-img');
        this.refs.modal            = document.getElementById('chart-modal');
        this.refs.modalTitle       = document.getElementById('chart-title');
        this.refs.loadingText      = document.getElementById('loading-text');
        this.refs.timeRange        = document.getElementById('time-range');
        this.refs.toast            = document.getElementById('toast-container');
        this.refs.canvas           = document.getElementById('historyChart');

        this.refs.badges     = [];
        this.refs.valsT      = [];
        this.refs.valsH      = [];
        this.refs.valsN      = [];
        this.refs.timestamps = [];
        this.refs.ackBtns    = [];
        this.refs.offInputs  = [];
        this.refs.kpiCards   = [];
        this.refs.kpiDots    = [];
        this.refs.kpiN       = [];
        this.refs.kpiT       = [];
        this.refs.kpiH       = [];

        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            this.refs.badges[i]     = document.getElementById('badge-' + i);
            this.refs.valsT[i]      = document.getElementById('val-t' + i);
            this.refs.valsH[i]      = document.getElementById('val-h' + i);
            this.refs.valsN[i]      = document.getElementById('val-n' + i);
            this.refs.timestamps[i] = document.getElementById('ts-' + i);
            this.refs.offInputs[i]  = document.getElementById('off-' + i);
            this.refs.kpiCards[i]   = document.getElementById('kpi-card-' + i);
            this.refs.kpiDots[i]    = document.getElementById('kpi-dot-' + i);
            this.refs.kpiN[i]       = document.getElementById('kpi-n' + i);
            this.refs.kpiT[i]       = document.getElementById('kpi-t' + i);
            this.refs.kpiH[i]       = document.getElementById('kpi-h' + i);
            const badge = this.refs.badges[i];
            this.refs.ackBtns[i] = badge ? badge.querySelector('.ack-btn') : null;
        }
    }

    markConfigPending(holdMs = 5000) {
        this.state.pendingConfigUntil = Date.now() + holdMs;
        this.state.configVersion += 1;
    }

    isConfigPending() {
        return Date.now() < (this.state.pendingConfigUntil || 0);
    }

    openNodeOtaTab(nodeNum) {
        const num = Number(nodeNum) === 1 ? 1 : 2;
        const ip = num === 1 ? this.state.node1Ip : this.state.node2Ip;
        const fallbackHost = num === 1 ? 'cm-iot-node1.local' : 'cm-iot-node2.local';
        const url = ip ? `http://${ip}` : `http://${fallbackHost}`;

        const win = window.open(url, '_blank', 'noopener,noreferrer');
        if (win) {
            this.showToast(`↗ เปิดหน้า OTA Node ${num} (${url}) ในแท็บใหม่แล้ว`, 'info');
        } else {
            this.showToast(`⚠️ เบราว์เซอร์บล็อกแท็บใหม่ กรุณาอนุญาต Pop-up หรือเข้า ${url}`, 'warn');
        }
    }

    highlightBadge(nodeId, active) {
        const badge = this.refs.badges[nodeId];
        if (!badge) return;
        badge.classList.toggle('is-highlighted', !!active);
    }

    // ---------- PIN POSITIONS & GOOGLE SHEET SYNC ----------
    loadPinPositions() {
        let saved = null;
        try {
            saved = JSON.parse(localStorage.getItem('scada_pin_positions'));
        } catch (e) {}

        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const def = this.config.DEFAULT_PINS[i] || { top: 50, left: 50 };
            const top = (saved && saved[i] && Number.isFinite(Number(saved[i].top))) ? Number(saved[i].top) : def.top;
            const left = (saved && saved[i] && Number.isFinite(Number(saved[i].left))) ? Number(saved[i].left) : def.left;
            this.state.pins[i] = { top, left };
            this.applyPinStyle(i);
        }
        this.updatePinReadout();
    }

    applyPinStyle(nodeId) {
        const badge = this.refs.badges[nodeId];
        const pos = this.state.pins[nodeId];
        if (!badge || !pos) return;
        badge.style.top = pos.top + '%';
        badge.style.left = pos.left + '%';
    }

    updatePinReadout() {
        if (!this.refs.pinCoordReadout) return;
        const parts = [];
        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const p = this.state.pins[i];
            parts.push(`#${i}(${p.top}%,${p.left}%)`);
        }
        this.refs.pinCoordReadout.textContent = parts.join(' | ');
    }

    toggleEditPin() {
        this.state.editPinMode = !this.state.editPinMode;
        this.refs.mapContainer.classList.toggle('edit-mode', this.state.editPinMode);
        this.refs.pinCoordBar.classList.toggle('hidden', !this.state.editPinMode);

        if (this.state.editPinMode) {
            this.refs.btnEditPin.classList.replace('bg-slate-800', 'bg-sky-600');
            this.refs.btnEditPin.classList.replace('text-sky-300', 'text-white');
            this.showToast('📍 ลากการ์ดไปวางตรงจุด แล้วกด "บันทึกลง Sheet"', 'info');
        } else {
            this.refs.btnEditPin.classList.replace('bg-sky-600', 'bg-slate-800');
            this.refs.btnEditPin.classList.replace('text-white', 'text-sky-300');
        }
        this.fitMapToViewport();
    }

    resetPinPositions() {
        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const def = this.config.DEFAULT_PINS[i] || { top: 50, left: 50 };
            this.state.pins[i] = { ...def };
            this.applyPinStyle(i);
        }
        localStorage.setItem('scada_pin_positions', JSON.stringify(this.state.pins));
        this.updatePinReadout();
        this.showToast('↩️ รีเซ็ตพิกัดกลับค่าเริ่มต้นแล้ว (กดบันทึกลง Sheet เพื่อยืนยัน)', 'info');
    }

    async fetchPinsFromSheet(isInitial = false) {
        if (this.state.syncingPins || this.state.editPinMode) return;
        this.state.syncingPins = true;
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.config.FETCH_TIMEOUT);
            const res = await fetch(`${this.config.SCRIPT_URL}?action=getPins`, {
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            const data = await res.json();

            if (data && data.pins && !this.state.editPinMode) {
                let changed = false;
                for (let i = 1; i <= this.config.NODE_COUNT; i++) {
                    const remotePin = data.pins[i] || data.pins[String(i)];
                    if (!remotePin) continue;
                    const topVal = this.parseSensorNumber(remotePin.top);
                    const leftVal = this.parseSensorNumber(remotePin.left);
                    if (topVal !== null && leftVal !== null) {
                        if (this.state.pins[i].top !== topVal || this.state.pins[i].left !== leftVal) {
                            changed = true;
                        }
                        this.state.pins[i] = { top: topVal, left: leftVal };
                        this.applyPinStyle(i);
                    }
                }
                if (changed) {
                    localStorage.setItem('scada_pin_positions', JSON.stringify(this.state.pins));
                    this.updatePinReadout();
                    if (!isInitial) {
                        this.showToast('📍 อัปเดตตำแหน่งจุดจาก Sheet แล้ว', 'info');
                    }
                }
            }
        } catch (err) {
            console.error('Fetch Pins Error:', err);
        } finally {
            this.state.syncingPins = false;
        }
    }

    async savePinsToSheet() {
        if (this.state.syncingPins) return;
        this.state.syncingPins = true;
        const btn = this.refs.btnSavePins;
        const oldText = btn.textContent;
        btn.textContent = '⏳ กำลังบันทึก...';
        btn.disabled = true;

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.config.FETCH_TIMEOUT);
            const res = await fetch(this.config.SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({
                    action: 'setPins',
                    pins: this.state.pins
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            const result = await res.json();

            if (result && result.status === 'ok') {
                localStorage.setItem('scada_pin_positions', JSON.stringify(this.state.pins));
                this.showToast('☁️ บันทึกพิกัดจุด 1-5 ลง Sheet (Pin_Config) แล้ว!', 'success');
                if (this.state.editPinMode) this.toggleEditPin();
            } else {
                throw new Error('Save failed');
            }
        } catch (err) {
            console.error('Save Pins Error:', err);
            this.showToast('⚠️ บันทึกพิกัดลง Sheet ไม่สำเร็จ', 'error');
        } finally {
            btn.textContent = oldText;
            btn.disabled = false;
            this.state.syncingPins = false;
        }
    }

    setupPinDrag() {
        let draggingNode = null;

        const onPointerMove = (e) => {
            if (!draggingNode || !this.state.editPinMode) return;
            e.preventDefault();
            e.stopPropagation();
            const clientX = e.touches ? e.touches[0].clientX : e.clientX;
            const clientY = e.touches ? e.touches[0].clientY : e.clientY;
            const rect = this.refs.mapContainer.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            const pctLeft = Math.max(2, Math.min(98, ((clientX - rect.left) / rect.width) * 100));
            const pctTop  = Math.max(2, Math.min(98, ((clientY - rect.top) / rect.height) * 100));

            this.state.pins[draggingNode] = {
                top: Number(pctTop.toFixed(1)),
                left: Number(pctLeft.toFixed(1))
            };
            this.applyPinStyle(draggingNode);
            this.updatePinReadout();
        };

        const onPointerUp = () => {
            if (!draggingNode) return;
            draggingNode = null;
            this.markConfigPending(4000);
            localStorage.setItem('scada_pin_positions', JSON.stringify(this.state.pins));
        };

        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const badge = this.refs.badges[i];
            if (!badge) continue;
            badge.addEventListener('mousedown', (e) => {
                if (!this.state.editPinMode) return;
                e.stopPropagation();
                e.preventDefault();
                draggingNode = i;
            });
            badge.addEventListener('touchstart', (e) => {
                if (!this.state.editPinMode) return;
                e.stopPropagation();
                draggingNode = i;
            }, { passive: true });
        }

        window.addEventListener('mousemove', onPointerMove, { passive: false });
        window.addEventListener('mouseup', onPointerUp);
        window.addEventListener('touchmove', onPointerMove, { passive: false });
        window.addEventListener('touchend', onPointerUp);
    }

    handleBadgeClick(nodeId) {
        if (this.state.editPinMode) return;
        this.openChart(nodeId);
    }

    // ---------- FIT TO SCREEN & DYNAMIC BADGE SCALING ----------
    setupFitAndScale() {
        const recalc = () => this.fitMapToViewport();

        if (this.refs.mapImg && this.refs.mapImg.complete && this.refs.mapImg.naturalWidth > 0) {
            recalc();
        } else if (this.refs.mapImg) {
            this.refs.mapImg.addEventListener('load', recalc);
        }

        if (window.ResizeObserver && this.refs.mapViewport) {
            const ro = new ResizeObserver(() => recalc());
            ro.observe(this.refs.mapViewport);
        } else {
            window.addEventListener('resize', recalc);
        }
    }

    fitMapToViewport() {
        const vp = this.refs.mapViewport;
        const img = this.refs.mapImg;
        if (!vp || !img || !this.refs.mapContainer) return;

        const vpW = vp.clientWidth;
        const vpH = vp.clientHeight;
        if (vpW <= 0 || vpH <= 0) return;

        const natW = img.naturalWidth || 1600;
        const natH = img.naturalHeight || 900;
        const imgAspect = natW / natH;
        const vpAspect = vpW / vpH;

        let fitWidth = vpW;
        if (vpAspect > imgAspect) {
            fitWidth = vpH * imgAspect;
        }

        const targetWidth = Math.round(fitWidth * this.state.mapZoom);
        this.refs.mapContainer.style.width = targetWidth + 'px';

        const badgeScale = Math.max(0.55, Math.min(1.45, targetWidth / this.config.BASE_MAP_WIDTH));
        this.refs.mapContainer.style.setProperty('--badge-scale', badgeScale.toFixed(3));
    }

    toggleCalibPanel() {
        if (!this.refs.calibPanel) return;
        this.refs.calibPanel.classList.toggle('hidden');
        this.fitMapToViewport();
    }

    // ---------- SAFE NUMBER PARSER ----------
    parseSensorNumber(raw) {
        if (raw === undefined || raw === null || raw === '') return null;
        if (typeof raw === 'boolean') return null;
        const num = Number(raw);
        if (!Number.isFinite(num) || num === -99) return null;
        return num;
    }

    isExplicitErrorCode(raw) {
        if (raw === undefined || raw === null || raw === '') return false;
        const num = Number(raw);
        return Number.isFinite(num) && num === -99;
    }

    // ---------- AUDIO ----------
    toggleAudio() {
        if (!this.state.audioEnabled) {
            if (!this.state.audioCtx) {
                this.state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            }
            if (this.state.audioCtx.state === 'suspended') this.state.audioCtx.resume();
            this.state.audioEnabled = true;

            this.refs.btnAudio.textContent = '🔊 เสียง: เปิด';
            this.refs.btnAudio.className = 'px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold rounded border border-emerald-400 shadow transition';
            this.showToast('🔊 ระบบเสียงเปิด', 'success');
        } else {
            this.state.audioEnabled = false;
            this.stopSiren();

            this.refs.btnAudio.textContent = '🔇 เสียง: ปิด';
            this.refs.btnAudio.className = 'px-2.5 py-1 bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold rounded border border-rose-400 shadow transition';
        }
    }

    playSirenSound() {
        if (!this.state.audioEnabled || !this.state.audioCtx) return;
        const ctx = this.state.audioCtx;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(800, ctx.currentTime);
        osc.frequency.setValueAtTime(1000, ctx.currentTime + 0.25);
        gain.gain.setValueAtTime(0.1, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.5);
    }

    triggerAlarm(shouldAlarm) {
        if (shouldAlarm) {
            if (!this.state.alarmInterval) {
                this.state.alarmInterval = setInterval(() => this.playSirenSound(), this.config.SIREN_INTERVAL);
            }
        } else {
            this.stopSiren();
        }
    }

    stopSiren() {
        if (this.state.alarmInterval) {
            clearInterval(this.state.alarmInterval);
            this.state.alarmInterval = null;
        }
    }

    testSiren() {
        if (!this.state.audioEnabled) {
            this.showToast('⚠️ กรุณาเปิดระบบเสียงก่อน', 'warn');
            return;
        }
        this.playSirenSound();
        this.showToast('🔔 ทดสอบเสียง', 'info');
    }

    // ---------- ALARM LIMITS & CALIBRATION OFFSETS + MQTT + GOOGLE SHEET SYNC ----------
    setupAlarmLimits() {
        const savedWarn = this.parseSensorNumber(localStorage.getItem('scada_limit_warn'));
        const savedCrit = this.parseSensorNumber(localStorage.getItem('scada_limit_crit'));
        if (savedWarn !== null && this.refs.limitWarn) this.refs.limitWarn.value = savedWarn;
        if (savedCrit !== null && this.refs.limitCrit) this.refs.limitCrit.value = savedCrit;

        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const savedOff = this.parseSensorNumber(localStorage.getItem('scada_offset_' + i));
            if (savedOff !== null) {
                this.state.offsets[i] = savedOff;
                if (this.refs.offInputs[i]) this.refs.offInputs[i].value = savedOff;
            }
        }

        const onUserChange = () => {
            this.markConfigPending(6000);

            const { warn, crit } = this.getLimits();
            if (this.refs.limitWarn) this.refs.limitWarn.value = warn;
            if (this.refs.limitCrit) this.refs.limitCrit.value = crit;
            localStorage.setItem('scada_limit_warn', String(warn));
            localStorage.setItem('scada_limit_crit', String(crit));

            if (this.state.lastData) this.applyData(this.state.lastData);
            if (this.state.chart && !this.refs.modal.classList.contains('hidden')) {
                this.renderChart();
            }

            this.publishConfigToMqtt(warn, crit);

            if (this.state.saveAlarmTimer) clearTimeout(this.state.saveAlarmTimer);
            if (this.refs.alarmSyncStatus) this.refs.alarmSyncStatus.textContent = '⏳';
            this.state.saveAlarmTimer = setTimeout(() => {
                this.saveConfigToSheet(warn, crit);
            }, 500);
        };

        if (this.refs.limitWarn) this.refs.limitWarn.addEventListener('change', onUserChange);
        if (this.refs.limitCrit) this.refs.limitCrit.addEventListener('change', onUserChange);

        this.fetchAlarmLimitsFromSheet(true);
        setInterval(() => {
            const activeEl = document.activeElement;
            if (activeEl === this.refs.limitWarn || activeEl === this.refs.limitCrit) return;
            if (this.refs.offInputs.includes(activeEl)) return;
            if (this.state.saveAlarmTimer || this.isConfigPending()) return;
            this.fetchAlarmLimitsFromSheet(false);
            this.fetchPinsFromSheet(false);
        }, this.config.ALARM_SYNC_MS);
    }

    publishConfigToMqtt(warn, crit) {
        if (!this.client || !this.client.connected) {
            this.showToast('⚠️ MQTT ยังไม่เชื่อมต่อ จึงส่ง Offset สดไม่ได้ (จะซิงก์ผ่าน Sheet แทน)', 'warn');
            return;
        }

        const payload = JSON.stringify({
            warn: warn,
            crit: crit,
            off1: this.state.offsets[1],
            off2: this.state.offsets[2],
            off3: this.state.offsets[3],
            off4: this.state.offsets[4],
            off5: this.state.offsets[5],
            ver: this.state.configVersion,
            ts: Date.now()
        });

        this.client.publish(this.config.MQTT_CONFIG_TOPIC, payload, { qos: 1, retain: true }, (err) => {
            if (err) {
                console.error('MQTT Config Publish Error:', err);
                this.showToast('⚠️ ส่ง Offset ผ่าน MQTT ไม่สำเร็จ', 'warn');
            } else {
                this.showToast('⚡ ส่ง Offset dBA ไปยัง Node 1 & Node 2 เรียลไทม์แล้ว', 'info');
            }
        });
    }

    saveCalibration() {
        this.markConfigPending(6000);

        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const inputEl = this.refs.offInputs[i];
            let val = inputEl ? this.parseSensorNumber(inputEl.value) : this.state.offsets[i];
            if (val === null) val = 0;
            val = Math.max(-30, Math.min(30, val));
            if (inputEl) inputEl.value = val;
            this.state.offsets[i] = val;
            localStorage.setItem('scada_offset_' + i, String(val));
        }

        if (this.state.lastData) this.applyData(this.state.lastData);

        const { warn, crit } = this.getLimits();
        this.publishConfigToMqtt(warn, crit);

        if (this.state.saveAlarmTimer) clearTimeout(this.state.saveAlarmTimer);
        this.saveConfigToSheet(warn, crit);
    }

    async fetchAlarmLimitsFromSheet(isInitial = false) {
        if (this.state.syncingAlarm) return;
        if (!isInitial && (this.isConfigPending() || this.state.saveAlarmTimer)) return;

        const requestStartedAt = Date.now();
        this.state.syncingAlarm = true;
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.config.FETCH_TIMEOUT);
            const res = await fetch(`${this.config.SCRIPT_URL}?action=getAlarm`, {
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            const data = await res.json();

            if (!isInitial && (this.isConfigPending() || this.state.saveAlarmTimer || requestStartedAt < (this.state.pendingConfigUntil - 6000))) {
                return;
            }

            const remoteWarn = this.parseSensorNumber(data.warn);
            const remoteCrit = this.parseSensorNumber(data.crit);
            let changed = false;

            if (remoteWarn !== null && remoteCrit !== null) {
                const currentWarn = this.refs.limitWarn ? Number(this.refs.limitWarn.value) : remoteWarn;
                const currentCrit = this.refs.limitCrit ? Number(this.refs.limitCrit.value) : remoteCrit;
                if (currentWarn !== remoteWarn || currentCrit !== remoteCrit) changed = true;

                if (this.refs.limitWarn && document.activeElement !== this.refs.limitWarn) {
                    this.refs.limitWarn.value = remoteWarn;
                }
                if (this.refs.limitCrit && document.activeElement !== this.refs.limitCrit) {
                    this.refs.limitCrit.value = remoteCrit;
                }
                localStorage.setItem('scada_limit_warn', String(remoteWarn));
                localStorage.setItem('scada_limit_crit', String(remoteCrit));
            }

            for (let i = 1; i <= this.config.NODE_COUNT; i++) {
                const remoteOff = this.parseSensorNumber(data['off' + i]);
                if (remoteOff !== null && this.state.offsets[i] !== remoteOff) {
                    this.state.offsets[i] = remoteOff;
                    if (this.refs.offInputs[i] && document.activeElement !== this.refs.offInputs[i]) {
                        this.refs.offInputs[i].value = remoteOff;
                    }
                    localStorage.setItem('scada_offset_' + i, String(remoteOff));
                    changed = true;
                }
            }

            if (changed) {
                if (this.state.lastData) this.applyData(this.state.lastData);
                if (this.state.chart && !this.refs.modal.classList.contains('hidden')) {
                    this.renderChart();
                }
                if (!isInitial) {
                    this.showToast('🔄 ซิงก์ค่าตั้งและชดเชย dBA จาก Sheet แล้ว', 'info');
                }
            }

            if (this.refs.alarmSyncStatus) {
                this.refs.alarmSyncStatus.textContent = '☁️';
                this.refs.alarmSyncStatus.title = 'ซิงก์กับ Google Sheet แล้ว';
            }
        } catch (err) {
            console.error('Fetch Alarm Config Error:', err);
            if (this.refs.alarmSyncStatus) {
                this.refs.alarmSyncStatus.textContent = '⚠️';
                this.refs.alarmSyncStatus.title = 'ดึงค่าจาก Sheet ไม่สำเร็จ';
            }
        } finally {
            this.state.syncingAlarm = false;
        }
    }

    async saveConfigToSheet(warn, crit) {
        this.state.saveAlarmTimer = null;
        this.state.syncingAlarm = true;
        if (this.refs.alarmSyncStatus) this.refs.alarmSyncStatus.textContent = '⏳';

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.config.FETCH_TIMEOUT);
            const res = await fetch(this.config.SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({
                    action: 'setAlarm',
                    warn: warn,
                    crit: crit,
                    off1: this.state.offsets[1],
                    off2: this.state.offsets[2],
                    off3: this.state.offsets[3],
                    off4: this.state.offsets[4],
                    off5: this.state.offsets[5],
                    ver: this.state.configVersion
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);
            const result = await res.json();

            if (result && result.status === 'ok') {
                this.state.pendingConfigUntil = Date.now() + 2000;
                if (this.refs.alarmSyncStatus) {
                    this.refs.alarmSyncStatus.textContent = '☁️';
                    this.refs.alarmSyncStatus.title = 'บันทึกลง Google Sheet แล้ว';
                }
                this.showToast(`☁️ บันทึกเกณฑ์ (${warn}/${crit} dBA) และค่าชดเชยลง Sheet แล้ว`, 'success');
            } else {
                throw new Error('Invalid response');
            }
        } catch (err) {
            console.error('Save Config Error:', err);
            this.state.pendingConfigUntil = Date.now() + 8000;
            if (this.refs.alarmSyncStatus) {
                this.refs.alarmSyncStatus.textContent = '⚠️';
                this.refs.alarmSyncStatus.title = 'บันทึกไม่สำเร็จ';
            }
            this.showToast('⚠️ บันทึกลง Sheet ไม่สำเร็จ', 'error');
        } finally {
            this.state.syncingAlarm = false;
        }
    }

    getLimits() {
        let warn = this.refs.limitWarn ? this.parseSensorNumber(this.refs.limitWarn.value) : null;
        let crit = this.refs.limitCrit ? this.parseSensorNumber(this.refs.limitCrit.value) : null;
        if (warn === null) warn = this.config.DEFAULT_WARN;
        if (crit === null) crit = this.config.DEFAULT_CRIT;
        warn = Math.max(30, Math.min(150, warn));
        crit = Math.max(30, Math.min(150, crit));
        if (crit <= warn) crit = Math.min(150, warn + 1);
        return { warn, crit };
    }

    // ---------- MAP ZOOM / PAN / PINCH-TO-ZOOM ----------
    setupMapZoom() {
        const slider = this.refs.mapScroll;
        if (!slider) return;

        let isMouseDown = false;
        let wasDragging = false;
        let startX = 0, startY = 0, scrollLeft = 0, scrollTop = 0;

        slider.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || this.state.editPinMode) return;
            isMouseDown = true;
            wasDragging = false;
            slider.classList.add('cursor-grabbing');
            startX = e.pageX - slider.offsetLeft;
            startY = e.pageY - slider.offsetTop;
            scrollLeft = slider.scrollLeft;
            scrollTop = slider.scrollTop;
        });
        slider.addEventListener('mouseleave', () => {
            isMouseDown = false;
            slider.classList.remove('cursor-grabbing');
        });
        slider.addEventListener('mouseup', () => {
            isMouseDown = false;
            slider.classList.remove('cursor-grabbing');
        });
        slider.addEventListener('mousemove', (e) => {
            if (!isMouseDown) return;
            e.preventDefault();
            const x = e.pageX - slider.offsetLeft;
            const y = e.pageY - slider.offsetTop;
            const walkX = (x - startX) * 1.5;
            const walkY = (y - startY) * 1.5;
            if (Math.abs(walkX) > 5 || Math.abs(walkY) > 5) wasDragging = true;
            slider.scrollLeft = scrollLeft - walkX;
            slider.scrollTop = scrollTop - walkY;
        });

        slider.addEventListener('wheel', (e) => {
            e.preventDefault();
            const rect = slider.getBoundingClientRect();
            const focusX = e.clientX - rect.left;
            const focusY = e.clientY - rect.top;

            const oldZoom = this.state.mapZoom;
            const factor = e.deltaY < 0 ? 1.15 : 0.87;
            const newZoom = Math.max(1, Math.min(4, oldZoom * factor));
            if (Math.abs(newZoom - oldZoom) < 0.001) return;

            this.zoomAtPoint(newZoom, focusX, focusY);
        }, { passive: false });

        let isPinching = false;
        let isTouchPanning = false;
        let initialPinchDist = 0;
        let initialPinchZoom = 1;
        let touchStartX = 0, touchStartY = 0;
        let touchScrollLeft = 0, touchScrollTop = 0;
        let pinchRaf = null;

        const getDistance = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const getMidpoint = (t1, t2, rect) => ({
            x: ((t1.clientX + t2.clientX) / 2) - rect.left,
            y: ((t1.clientY + t2.clientY) / 2) - rect.top
        });

        slider.addEventListener('touchstart', (e) => {
            if (e.touches.length === 2) {
                isPinching = true;
                isTouchPanning = false;
                wasDragging = true;
                initialPinchDist = getDistance(e.touches[0], e.touches[1]);
                initialPinchZoom = this.state.mapZoom;
            } else if (e.touches.length === 1 && !this.state.editPinMode) {
                isTouchPanning = true;
                isPinching = false;
                wasDragging = false;
                touchStartX = e.touches[0].clientX;
                touchStartY = e.touches[0].clientY;
                touchScrollLeft = slider.scrollLeft;
                touchScrollTop = slider.scrollTop;
            }
        }, { passive: true });

        slider.addEventListener('touchmove', (e) => {
            if (isPinching && e.touches.length === 2) {
                e.preventDefault();
                const currentDist = getDistance(e.touches[0], e.touches[1]);
                if (initialPinchDist <= 0) return;

                const rect = slider.getBoundingClientRect();
                const mid = getMidpoint(e.touches[0], e.touches[1], rect);
                const rawZoom = initialPinchZoom * (currentDist / initialPinchDist);
                const targetZoom = Math.max(1, Math.min(4, rawZoom));

                if (pinchRaf) cancelAnimationFrame(pinchRaf);
                pinchRaf = requestAnimationFrame(() => {
                    this.zoomAtPoint(targetZoom, mid.x, mid.y);
                });
            } else if (isTouchPanning && e.touches.length === 1) {
                const dx = e.touches[0].clientX - touchStartX;
                const dy = e.touches[0].clientY - touchStartY;

                if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
                    wasDragging = true;
                }
                if (this.state.mapZoom > 1.01) {
                    e.preventDefault();
                    slider.scrollLeft = touchScrollLeft - dx;
                    slider.scrollTop = touchScrollTop - dy;
                }
            }
        }, { passive: false });

        const onTouchEnd = (e) => {
            if (e.touches.length < 2 && isPinching) {
                isPinching = false;
                if (pinchRaf) {
                    cancelAnimationFrame(pinchRaf);
                    pinchRaf = null;
                }
            }
            if (e.touches.length === 1 && !this.state.editPinMode) {
                isTouchPanning = true;
                touchStartX = e.touches[0].clientX;
                touchStartY = e.touches[0].clientY;
                touchScrollLeft = slider.scrollLeft;
                touchScrollTop = slider.scrollTop;
            } else if (e.touches.length === 0) {
                isTouchPanning = false;
                setTimeout(() => { wasDragging = false; }, 60);
            }
        };

        slider.addEventListener('touchend', onTouchEnd, { passive: true });
        slider.addEventListener('touchcancel', onTouchEnd, { passive: true });

        slider.addEventListener('click', (e) => {
            if (wasDragging) {
                e.stopPropagation();
                e.preventDefault();
                wasDragging = false;
            }
        }, true);
    }

    zoomAtPoint(newZoom, focusX, focusY) {
        const slider = this.refs.mapScroll;
        const container = this.refs.mapContainer;
        if (!slider || !container) return;

        const oldW = container.offsetWidth || 1;
        const oldH = container.offsetHeight || 1;

        const ratioX = (slider.scrollLeft + focusX) / oldW;
        const ratioY = (slider.scrollTop + focusY) / oldH;

        this.state.mapZoom = Number(newZoom.toFixed(3));
        this.fitMapToViewport();

        const newW = container.offsetWidth;
        const newH = container.offsetHeight;

        if (this.state.mapZoom > 1.01) {
            slider.scrollLeft = (ratioX * newW) - focusX;
            slider.scrollTop = (ratioY * newH) - focusY;
        } else {
            slider.scrollLeft = 0;
            slider.scrollTop = 0;
        }
    }

    zoomMap(stepPercent) {
        const slider = this.refs.mapScroll;
        if (!slider) return;
        const delta = stepPercent / 100;
        const targetZoom = Math.max(1, Math.min(4, this.state.mapZoom + delta));
        this.zoomAtPoint(targetZoom, slider.clientWidth / 2, slider.clientHeight / 2);
    }

    resetZoom() {
        this.state.mapZoom = 1;
        this.fitMapToViewport();
        if (this.refs.mapScroll) {
            this.refs.mapScroll.scrollLeft = 0;
            this.refs.mapScroll.scrollTop = 0;
        }
    }

    // ---------- A11Y & MODAL DISMISS ----------
    setupBadgeKeyboard() {
        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const badge = this.refs.badges[i];
            if (!badge) continue;
            badge.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    this.handleBadgeClick(i);
                }
            });
        }
    }

    setupModalDismiss() {
        if (!this.refs.modal) return;
        this.refs.modal.addEventListener('click', (e) => {
            if (e.target === this.refs.modal) {
                this.closeChart();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (!this.refs.modal.classList.contains('hidden')) {
                    this.closeChart();
                }
            }
        });
    }

    // ---------- MQTT & PER-NODE STALE WATCHER ----------
    setupMQTT() {
        const options = {
            clientId: 'scada_web_' + Math.random().toString(16).substring(2, 8),
            username: this.config.MQTT_USER,
            password: this.config.MQTT_PASS,
            clean: true,
            reconnectPeriod: 3000,
            connectTimeout: 10000
        };
        const client = mqtt.connect(this.config.MQTT_URL, options);
        this.client = client;

        client.on('connect', () => {
            this.state.mqttConnected = true;
            this.updateStatus('🟢 Live', 'emerald');
            client.subscribe(this.config.MQTT_TOPIC, { qos: 0 });
            this.startStaleWatcher();
        });
        client.on('reconnect', () => {
            this.state.mqttConnected = false;
            this.updateStatus('🟡 Reconnecting...', 'amber');
        });
        client.on('offline', () => {
            this.state.mqttConnected = false;
            this.updateStatus('🔴 Offline', 'red');
            this.clearStaleData();
        });
        client.on('error', (err) => {
            console.error('MQTT Error:', err);
            this.state.mqttConnected = false;
            this.updateStatus('🔴 Error', 'red');
            this.clearStaleData();
        });
        client.on('message', (topic, payload) => {
            if (!topic.includes('scg/cement/environment_monitoring')) return;
            if (topic === this.config.MQTT_CONFIG_TOPIC) return;
            try {
                const data = JSON.parse(payload.toString());
                if (!data || typeof data !== 'object') return;
                const merged = Object.assign({}, this.state.lastData || {}, data);
                this.markNodesSeenFromPayload(topic, data);
                this.queueUpdate(merged);
                this.state.stale = false;
                this.updateStatus('🟢 Live', 'emerald');
            } catch (e) {
                console.error('Parse JSON error:', e);
            }
        });
    }

    markNodesSeenFromPayload(topic, data) {
        const now = Date.now();
        const isNode1Topic = /\/node1(\/|$)/i.test(topic);
        const isNode2Topic = /\/node2(\/|$)/i.test(topic);

        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            const hasNodeFields =
                data['n' + i] !== undefined ||
                data['t' + i] !== undefined ||
                data['h' + i] !== undefined;

            const matchesTopicGroup =
                (isNode1Topic && i === 1) ||
                (isNode2Topic && i >= 2);

            if (hasNodeFields || matchesTopicGroup) {
                this.state.lastSeenByNode[i] = now;
            }
        }
    }

    isNodeFresh(nodeId) {
        const seenAt = this.state.lastSeenByNode[nodeId] || 0;
        return seenAt > 0 && (Date.now() - seenAt) <= this.config.STALE_MS;
    }

    startStaleWatcher() {
        if (this.state.staleCheckTimer) clearInterval(this.state.staleCheckTimer);
        this.state.staleCheckTimer = setInterval(() => {
            if (!this.state.mqttConnected) return;

            const now = Date.now();
            let anyFresh = false;
            let anyExpired = false;

            for (let i = 1; i <= this.config.NODE_COUNT; i++) {
                const seenAt = this.state.lastSeenByNode[i] || 0;
                if (seenAt <= 0) continue;

                if ((now - seenAt) <= this.config.STALE_MS) {
                    anyFresh = true;
                } else {
                    anyExpired = true;
                    this.clearNodeDisplay(i, 'stale');
                }
            }

            if (!anyFresh && anyExpired) {
                this.state.stale = true;
                this.updateStatus('🟠 Stale Data', 'amber');
            } else if (anyFresh) {
                this.state.stale = false;
                this.updateStatus('🟢 Live', 'emerald');
            }
        }, 1000);
    }

    clearNodeDisplay(nodeId, reason = 'stale') {
        const isStale = reason === 'stale';
        const placeholder = isStale ? '--' : 'ERR';

        if (this.refs.valsT[nodeId]) this.refs.valsT[nodeId].textContent = placeholder;
        if (this.refs.valsH[nodeId]) this.refs.valsH[nodeId].textContent = placeholder;
        if (this.refs.valsN[nodeId]) {
            this.refs.valsN[nodeId].textContent = placeholder;
            this.refs.valsN[nodeId].classList.remove('alarm-text', 'warn-text');
        }
        if (this.refs.kpiT[nodeId]) this.refs.kpiT[nodeId].textContent = placeholder;
        if (this.refs.kpiH[nodeId]) this.refs.kpiH[nodeId].textContent = placeholder;
        if (this.refs.kpiN[nodeId]) {
            this.refs.kpiN[nodeId].textContent = placeholder;
            this.refs.kpiN[nodeId].className = isStale
                ? 'text-sm md:text-xl font-extrabold font-mono text-slate-100 leading-none'
                : 'text-sm md:text-xl font-extrabold font-mono text-amber-400 leading-none';
        }
        if (this.refs.kpiDot[nodeId]) {
            this.refs.kpiDot[nodeId].className = isStale
                ? 'w-2 h-2 rounded-full bg-slate-600'
                : 'w-2 h-2 rounded-full bg-amber-400';
        }
        if (this.refs.kpiCards[nodeId]) {
            this.refs.kpiCards[nodeId].classList.remove('border-amber-500', 'border-rose-500', 'bg-rose-950/40', 'bg-amber-950/30');
            this.refs.kpiCards[nodeId].classList.add(isStale ? 'border-slate-700/80' : 'border-amber-500/80');
        }
        if (isStale && this.refs.timestamps[nodeId]) {
            this.refs.timestamps[nodeId].textContent = '--:--:--';
        }

        const badge = this.refs.badges[nodeId];
        const ackBtn = this.refs.ackBtns[nodeId];
        if (badge) {
            badge.classList.remove('badge-warning', 'badge-critical', 'badge-warning-ack', 'badge-critical-ack');
            badge.classList.add('bg-slate-900/92', isStale ? 'border-slate-500' : 'border-amber-500/80');
            badge.setAttribute('data-state', isStale ? 'stale' : 'sensor-err');
            badge.title = isStale ? `จุดที่ ${nodeId}: ขาดการส่งข้อมูล (Stale)` : `จุดที่ ${nodeId}: โหนดออนไลน์ แต่เซนเซอร์อ่านไม่ได้ (-99)`;
        }
        if (ackBtn) ackBtn.classList.add('hidden');
        if (isStale) this.state.acknowledged.delete(nodeId);
    }

    updateStatus(text, color) {
        if (!this.refs.status) return;
        const map = {
            emerald: 'text-[10px] md:text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-950/80 border border-emerald-700/70 text-emerald-400',
            amber:   'text-[10px] md:text-xs font-bold px-2 py-0.5 rounded-full bg-amber-950/80 border border-amber-700/70 text-amber-400',
            red:     'text-[10px] md:text-xs font-bold px-2 py-0.5 rounded-full bg-rose-950/80 border border-rose-700/70 text-rose-400'
        };
        this.refs.status.textContent = text;
        this.refs.status.className = map[color] || map.emerald;
    }

    // ---------- DATA UPDATE (debounced) ----------
    queueUpdate(data) {
        this.state.pending = data;
        if (this.state.rafId) return;
        this.state.rafId = requestAnimationFrame(() => {
            this.state.rafId = null;
            this.applyData(this.state.pending);
        });
    }

    applyData(data) {
        if (!data || typeof data !== 'object') return;
        this.state.lastData = data;

        if (data.ip_node1 && typeof data.ip_node1 === 'string') {
            this.state.node1Ip = data.ip_node1;
            if (this.refs.ipNode1) this.refs.ipNode1.textContent = data.ip_node1;
            if (this.refs.btnOtaNode1) {
                this.refs.btnOtaNode1.title = `เปิดหน้า OTA Node 1 ในแท็บใหม่ (http://${data.ip_node1})`;
            }
        }
        if (data.ip_node2 && typeof data.ip_node2 === 'string') {
            this.state.node2Ip = data.ip_node2;
            if (this.refs.ipNode2) this.refs.ipNode2.textContent = data.ip_node2;
            if (this.refs.btnOtaNode2) {
                this.refs.btnOtaNode2.title = `เปิดหน้า OTA Node 2 ในแท็บใหม่ (http://${data.ip_node2})`;
            }
        }

        const { warn, crit } = this.getLimits();
        let anyCriticalUnacked = false;
        const now = new Date();
        const ts = now.toLocaleTimeString('th-TH', { hour12: false });

        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            if (!this.isNodeFresh(i)) {
                this.clearNodeDisplay(i, 'stale');
                continue;
            }

            const rawT = data['t' + i];
            const rawH = data['h' + i];
            const rawN = data['n' + i];

            const isErrT = this.isExplicitErrorCode(rawT);
            const isErrH = this.isExplicitErrorCode(rawH);
            const isErrN = this.isExplicitErrorCode(rawN);

            const valT = this.parseSensorNumber(rawT);
            const valH = this.parseSensorNumber(rawH);
            const rawOrCompN = this.parseSensorNumber(rawN);

            let valN = null;
            if (rawOrCompN !== null) {
                const espAppliedOff = this.parseSensorNumber(data['off' + i]) ?? 0;
                const webTargetOff = this.state.offsets[i] ?? 0;
                valN = Math.max(30, Math.min(130, rawOrCompN - espAppliedOff + webTargetOff));
            }

            const tStr = valT !== null ? valT.toFixed(1) : (isErrT ? 'ERR' : '--');
            const hStr = valH !== null ? valH.toFixed(1) : (isErrH ? 'ERR' : '--');

            if (this.refs.valsT[i]) this.refs.valsT[i].textContent = tStr;
            if (this.refs.valsH[i]) this.refs.valsH[i].textContent = hStr;
            if (this.refs.kpiT[i]) this.refs.kpiT[i].textContent = tStr;
            if (this.refs.kpiH[i]) this.refs.kpiH[i].textContent = hStr;

            const elN = this.refs.valsN[i];
            const kpiN = this.refs.kpiN[i];
            const kpiCard = this.refs.kpiCards[i];
            const kpiDot = this.refs.kpiDots[i];
            const badge = this.refs.badges[i];
            const ackBtn = this.refs.ackBtns[i];

            if (!badge || !elN) continue;

            badge.classList.remove(
                'badge-warning', 'badge-critical',
                'badge-warning-ack', 'badge-critical-ack',
                'bg-slate-900/92', 'border-slate-500', 'border-amber-500/80'
            );
            elN.classList.remove('alarm-text', 'warn-text');

            const hasAnySensorError = isErrT || isErrH || isErrN;

            if (kpiCard) {
                kpiCard.classList.remove('border-amber-500', 'border-rose-500', 'bg-rose-950/40', 'bg-amber-950/30', 'border-amber-500/80');
                kpiCard.classList.add(hasAnySensorError ? 'border-amber-500/80' : 'border-slate-700/80');
            }
            if (kpiN) {
                kpiN.className = isErrN
                    ? 'text-sm md:text-xl font-extrabold font-mono text-amber-400 leading-none'
                    : 'text-sm md:text-xl font-extrabold font-mono text-slate-100 leading-none';
            }
            if (kpiDot) {
                kpiDot.className = hasAnySensorError
                    ? 'w-2 h-2 rounded-full bg-amber-400'
                    : 'w-2 h-2 rounded-full bg-emerald-400';
            }

            if (valN !== null) {
                const nStr = valN.toFixed(1);
                elN.textContent = nStr;
                if (kpiN) kpiN.textContent = nStr;
                const isAcked = this.state.acknowledged.has(i);

                if (valN >= crit) {
                    badge.classList.add(isAcked ? 'badge-critical-ack' : 'badge-critical');
                    elN.classList.add('alarm-text');
                    if (kpiCard) {
                        kpiCard.classList.remove('border-slate-700/80', 'border-amber-500/80');
                        kpiCard.classList.add('border-rose-500', 'bg-rose-950/40');
                    }
                    if (kpiN) kpiN.className = 'text-sm md:text-xl font-extrabold font-mono text-rose-400 leading-none';
                    if (kpiDot) kpiDot.className = 'w-2 h-2 rounded-full bg-rose-500 animate-ping';

                    if (!isAcked) anyCriticalUnacked = true;
                    if (ackBtn) {
                        ackBtn.classList.remove('hidden', 'warn');
                        ackBtn.classList.add('crit');
                        if (isAcked) ackBtn.classList.add('hidden');
                    }
                } else if (valN >= warn) {
                    badge.classList.add(isAcked ? 'badge-warning-ack' : 'badge-warning');
                    elN.classList.add('warn-text');
                    if (kpiCard) {
                        kpiCard.classList.remove('border-slate-700/80', 'border-amber-500/80');
                        kpiCard.classList.add('border-amber-500', 'bg-amber-950/30');
                    }
                    if (kpiN) kpiN.className = 'text-sm md:text-xl font-extrabold font-mono text-amber-400 leading-none';
                    if (kpiDot) kpiDot.className = 'w-2 h-2 rounded-full bg-amber-400';

                    if (ackBtn) {
                        ackBtn.classList.remove('hidden', 'crit');
                        ackBtn.classList.add('warn');
                        if (isAcked) ackBtn.classList.add('hidden');
                    }
                } else {
                    this.state.acknowledged.delete(i);
                    badge.classList.add('bg-slate-900/92', hasAnySensorError ? 'border-amber-500/80' : 'border-slate-500');
                    if (ackBtn) ackBtn.classList.add('hidden');
                }
            } else {
                const nPlaceholder = isErrN ? 'ERR' : '--';
                elN.textContent = nPlaceholder;
                if (isErrN) elN.classList.add('warn-text');
                if (kpiN) {
                    kpiN.textContent = nPlaceholder;
                    kpiN.className = isErrN
                        ? 'text-sm md:text-xl font-extrabold font-mono text-amber-400 leading-none'
                        : 'text-sm md:text-xl font-extrabold font-mono text-slate-100 leading-none';
                }
                if (kpiDot) {
                    kpiDot.className = hasAnySensorError
                        ? 'w-2 h-2 rounded-full bg-amber-400'
                        : 'w-2 h-2 rounded-full bg-slate-600';
                }
                this.state.acknowledged.delete(i);
                badge.classList.add('bg-slate-900/92', hasAnySensorError ? 'border-amber-500/80' : 'border-slate-500');
                if (ackBtn) ackBtn.classList.add('hidden');
            }

            badge.setAttribute('data-state', hasAnySensorError ? 'sensor-err' : 'live');
            badge.title = hasAnySensorError
                ? `จุดที่ ${i}: โหนดออนไลน์ (อัปเดต ${ts}) แต่เซนเซอร์อ่านไม่ได้ (-99)`
                : `จุดที่ ${i}: ปกติ (อัปเดต ${ts})`;

            if (this.refs.timestamps[i]) this.refs.timestamps[i].textContent = ts;
        }

        this.triggerAlarm(anyCriticalUnacked);

        if (anyCriticalUnacked && !this.state.criticalActive) {
            this.showToast('🚨 ALARM: ค่าเสียงเกิน Critical (dBA)!', 'error');
        }
        this.state.criticalActive = anyCriticalUnacked;
    }

    clearStaleData() {
        this.state.stale = true;
        this.state.lastSeenByNode = {};
        for (let i = 1; i <= this.config.NODE_COUNT; i++) {
            this.clearNodeDisplay(i, 'stale');
        }
        this.state.criticalActive = false;
        this.stopSiren();
    }

    // ---------- ACK ----------
    acknowledge(nodeId) {
        this.state.acknowledged.add(nodeId);
        if (this.state.lastData) this.applyData(this.state.lastData);
        this.showToast(`✕ รับทราบ alarm จุดที่ ${nodeId}`, 'info');
    }

    // ---------- CHART (ดึงแยกตาม Node_1..Node_5 + เส้นกราฟต่อเนื่อง) ----------
    async openChart(nodeId) {
        this.state.activeNode = nodeId;
        if (this.refs.modalTitle) this.refs.modalTitle.textContent = `Trend History - จุดที่ ${nodeId}`;
        if (this.refs.modal) {
            this.refs.modal.classList.remove('hidden');
            this.refs.modal.classList.add('flex');
        }

        const cached = this.state.chartDataByNode[nodeId];
        if (Array.isArray(cached) && cached.length > 0) {
            this.state.chartData = cached;
            this.renderChart();
        } else if (!this.state.fetchingChart) {
            await this.fetchHistoryData(nodeId);
        }
    }

    closeChart() {
        if (!this.refs.modal) return;
        this.refs.modal.classList.add('hidden');
        this.refs.modal.classList.remove('flex');
    }

    async refreshChart() {
        const nodeId = this.state.activeNode;
        this.state.chartDataByNode[nodeId] = [];
        this.state.chartData = [];
        await this.fetchHistoryData(nodeId);
    }

    async fetchHistoryData(nodeId = this.state.activeNode) {
        if (this.state.fetchingChart) return;
        this.state.fetchingChart = true;
        if (this.refs.loadingText) this.refs.loadingText.classList.remove('hidden');

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.config.FETCH_TIMEOUT);
            const res = await fetch(`${this.config.SCRIPT_URL}?node=${nodeId}`, { signal: controller.signal });
            clearTimeout(timeoutId);
            const data = await res.json();

            if (!Array.isArray(data) || data.length === 0) {
                this.showToast(`ยังไม่มีข้อมูลย้อนหลังของจุดที่ ${nodeId}`, 'warn');
            } else {
                this.state.chartDataByNode[nodeId] = data;
                if (this.state.activeNode === nodeId) {
                    this.state.chartData = data;
                    this.renderChart();
                }
            }
        } catch (err) {
            console.error('Fetch Error:', err);
            this.showToast(
                err.name === 'AbortError' ? 'หมดเวลาเชื่อมต่อเซิร์ฟเวอร์' : 'ไม่สามารถดึงข้อมูลได้',
                'error'
            );
        } finally {
            if (this.refs.loadingText) this.refs.loadingText.classList.add('hidden');
            this.state.fetchingChart = false;
        }
    }

    renderChart() {
        if (!Array.isArray(this.state.chartData) || this.state.chartData.length === 0 || !this.refs.canvas) return;

        const hours = this.refs.timeRange ? (parseInt(this.refs.timeRange.value, 10) || 24) : 24;
        const now = Date.now();
        const filtered = this.state.chartData.filter(row => {
            if (!row || !row.time) return false;
            const t = new Date(row.time).getTime();
            return Number.isFinite(t) && (now - t) <= (hours * 3600000);
        });

        const { warn, crit } = this.getLimits();
        const labels = [], dataT = [], dataH = [], dataN = [], warnLine = [], critLine = [];

        for (const row of filtered) {
            const d = new Date(row.time);
            labels.push(
                String(d.getHours()).padStart(2, '0') + ':' +
                String(d.getMinutes()).padStart(2, '0')
            );
            dataT.push(this.parseSensorNumber(row['t' + this.state.activeNode]));
            dataH.push(this.parseSensorNumber(row['h' + this.state.activeNode]));
            dataN.push(this.parseSensorNumber(row['n' + this.state.activeNode]));
            warnLine.push(warn);
            critLine.push(crit);
        }

        if (this.state.chart) {
            this.state.chart.data.labels = labels;
            this.state.chart.data.datasets[0].data = dataT;
            this.state.chart.data.datasets[1].data = dataH;
            this.state.chart.data.datasets[2].data = dataN;
            this.state.chart.data.datasets[3].label = `Warn (${warn} dBA)`;
            this.state.chart.data.datasets[3].data = warnLine;
            this.state.chart.data.datasets[4].label = `Crit (${crit} dBA)`;
            this.state.chart.data.datasets[4].data = critLine;
            this.state.chart.update('none');
        } else {
            const ctx = this.refs.canvas.getContext('2d');
            this.state.chart = new Chart(ctx, {
                type: 'line',
                data: {
                    labels,
                    datasets: [
                        { label: 'อุณหภูมิ (°C)', data: dataT, borderColor: '#fbbf24', backgroundColor: 'rgba(251,191,36,0.1)',  yAxisID: 'y',  tension: 0.3, pointRadius: 1, spanGaps: true },
                        { label: 'ความชื้น (%)',  data: dataH, borderColor: '#60a5fa', backgroundColor: 'rgba(96,165,250,0.1)',  yAxisID: 'y',  tension: 0.3, pointRadius: 1, spanGaps: true },
                        { label: 'เสียง (dBA)',   data: dataN, borderColor: '#fb7185', backgroundColor: 'rgba(251,113,133,0.1)', yAxisID: 'y1', tension: 0.3, pointRadius: 1, spanGaps: true },
                        { label: `Warn (${warn} dBA)`, data: warnLine, borderColor: '#f59e0b', borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, fill: false, yAxisID: 'y1' },
                        { label: `Crit (${crit} dBA)`, data: critLine, borderColor: '#ef4444', borderDash: [3, 3], borderWidth: 1.5, pointRadius: 0, fill: false, yAxisID: 'y1' }
                    ]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: { legend: { labels: { color: '#cbd5e1', font: { size: 10 } } } },
                    scales: {
                        x:  { ticks: { color: '#94a3b8', maxTicksLimit: 12 }, grid: { color: '#334155' } },
                        y:  { type: 'linear', position: 'left',  min: 0, max: 100, ticks: { color: '#cbd5e1' }, grid: { color: '#334155' }, title: { display: true, text: '°C / %', color: '#cbd5e1' } },
                        y1: { type: 'linear', position: 'right', min: 30, max: 130, ticks: { color: '#fb7185' }, grid: { drawOnChartArea: false }, title: { display: true, text: 'dBA', color: '#fb7185' } }
                    }
                }
            });
        }
    }

    // ---------- TOAST ----------
    showToast(message, type = 'info') {
        if (!this.refs.toast) return;
        const colors = {
            info:    'bg-blue-600',
            warn:    'bg-amber-600',
            error:   'bg-rose-600',
            success: 'bg-emerald-600'
        };
        const el = document.createElement('div');
        el.className = `toast px-4 py-2 rounded shadow-lg text-white text-sm font-bold pointer-events-auto ${colors[type] || colors.info}`;
        el.textContent = message;
        this.refs.toast.appendChild(el);
        setTimeout(() => {
            el.style.transition = 'opacity 0.3s, transform 0.3s';
            el.style.opacity = '0';
            el.style.transform = 'translateX(100%)';
            setTimeout(() => el.remove(), 300);
        }, 3500);
    }
}

window.SCADA_CONFIG = Object.assign({}, DEFAULT_SCADA_CONFIG, window.SCADA_CONFIG || {});
const app = new ScadaApp(window.SCADA_CONFIG);

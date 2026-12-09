// เพิ่มใน this.state:
// sensorErrorByNode: {}, // { [nodeId]: { t: bool, h: bool, n: bool } }

clearNodeDisplay(nodeId, reason = 'stale') {
    const isErr = reason === 'error';
    const placeholder = isErr ? 'ERR' : '--';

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
        this.refs.kpiN[nodeId].className = isErr
            ? 'text-sm md:text-xl font-extrabold font-mono text-amber-400 leading-none'
            : 'text-sm md:text-xl font-extrabold font-mono text-slate-100 leading-none';
    }
    if (this.refs.kpiDot[nodeId]) {
        this.refs.kpiDot[nodeId].className = isErr
            ? 'w-2 h-2 rounded-full bg-amber-400'
            : 'w-2 h-2 rounded-full bg-slate-600';
    }
    if (this.refs.kpiCards[nodeId]) {
        this.refs.kpiCards[nodeId].classList.remove('border-amber-500', 'border-rose-500', 'bg-rose-950/40', 'bg-amber-950/30');
        this.refs.kpiCards[nodeId].classList.add(isErr ? 'border-amber-500/80' : 'border-slate-700/80');
    }

    if (!isErr && this.refs.timestamps[nodeId]) {
        this.refs.timestamps[nodeId].textContent = '--:--:--';
    }

    const badge = this.refs.badges[nodeId];
    const ackBtn = this.refs.ackBtns[nodeId];
    if (badge) {
        badge.classList.remove('badge-warning', 'badge-critical', 'badge-warning-ack', 'badge-critical-ack');
        badge.classList.add('bg-slate-900/92', isErr ? 'border-amber-500/80' : 'border-slate-500');
        badge.setAttribute('data-state', reason);
    }
    if (ackBtn) ackBtn.classList.add('hidden');
    if (!isErr) this.state.acknowledged.delete(nodeId);
}

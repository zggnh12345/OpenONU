'use strict';
'require fs';
'require uci';
'require rpc';
'require poll';
'require ui';
'require view';

/* Lightweight SmartDNS panel: ubus/rpcd only, no smartdns-ui.so / wwwroot */

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

const callStats = L.bind(function() {
	return fs.exec('/usr/libexec/smartdns-call', ['stats']).then(function(res) {
		if (res.code !== 0)
			throw new Error(res.stderr || 'stats failed');
		try { return JSON.parse(res.stdout || '{}'); }
		catch (e) { throw new Error('invalid stats JSON'); }
	});
});

const callRestart = function() {
	return fs.exec('/etc/init.d/smartdns', ['restart']);
};

function el(tag, cls, text) {
	const n = E(tag, cls || '');
	if (text != null)
		n.textContent = String(text);
	return n;
}

function statCard(label, value, unit, tone) {
	let c = el('div', 'cbi-section-card lite-card');
	c.style.cssText = 'flex:1 1 130px;min-width:130px;padding:12px 14px;border-radius:10px;' +
		'background:var(--onu-bg-surface,#fff);border:1px solid var(--border,#e5e7eb);';
	c.appendChild(el('div', 'lite-label', label)).style.cssText =
		'font-size:11px;opacity:.6;margin-bottom:6px;';
	let v = el('div', 'lite-value', value);
	v.style.cssText = 'font-size:23px;font-weight:700;line-height:1.1;color:' +
		(tone || 'var(--onu-brand,#394eff)') + ';';
	c.appendChild(v);
	if (unit) {
		let u = el('span', 'lite-unit', ' ' + unit);
		u.style.cssText = 'font-size:11px;font-weight:400;opacity:.6;';
		v.appendChild(u);
	}
	return c;
}

function chartSVG(bars, labels, color) {
	const w = 640, h = 150, pad = 26, n = Math.max(bars.length, 1);
	const max = Math.max.apply(null, bars.concat([1]));
	const bw = (w - pad * 2) / n;
	let svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
	svg.style.cssText = 'width:100%;height:150px;display:block;';
	for (let i = 0; i <= 3; i++) {
		const y = pad + (h - pad * 2) * i / 3;
		let line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
		line.setAttribute('x1', pad); line.setAttribute('x2', w - pad);
		line.setAttribute('y1', y); line.setAttribute('y2', y);
		line.setAttribute('stroke', 'currentColor'); line.setAttribute('opacity', '.12');
		svg.appendChild(line);
	}
	bars.forEach(function(v, i) {
		const bh = (v / max) * (h - pad * 2);
		const x = pad + i * bw + bw * 0.15;
		const y = h - pad - bh;
		let r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
		r.setAttribute('x', x); r.setAttribute('y', y);
		r.setAttribute('width', Math.max(bw * 0.7, 2)); r.setAttribute('height', Math.max(bh, 1));
		r.setAttribute('rx', 3); r.setAttribute('fill', color || 'var(--onu-brand,#394eff)');
		r.setAttribute('opacity', v ? '.9' : '.2');
		let t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
		t.textContent = (labels[i] || '') + ': ' + v;
		r.appendChild(t);
		svg.appendChild(r);
	});
	labels.forEach(function(lb, i) {
		if (i % Math.max(1, Math.ceil(n / 8)) !== 0)
			return;
		let t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
		t.setAttribute('x', pad + i * bw + bw / 2); t.setAttribute('y', h - 6);
		t.setAttribute('font-size', '10'); t.setAttribute('text-anchor', 'middle');
		t.setAttribute('fill', 'currentColor'); t.setAttribute('opacity', '.55');
		t.textContent = lb || '';
		svg.appendChild(t);
	});
	return svg;
}

function section(title) {
	const s = el('div', 'cbi-section');
	s.style.cssText = 'margin-top:14px;';
	const h = el('h3', '', title);
	h.style.cssText = 'margin:0 0 10px;font-size:14px;font-weight:600;';
	s.appendChild(h);
	return s;
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('smartdns'),
			callServiceList('smartdns'),
			callStats().catch(function() { return {}; })
		]);
	},

	render: function(data) {
		const uciCfg = data[0], svc = data[1] || {}, stats = data[2] || {};
		const inst = svc.smartdns && svc.smartdns.instances &&
			svc.smartdns.instances.smartdns || {};
		const running = inst.running === true;
		const enabled = uci.get_first('smartdns', 'smartdns', 'enabled') === '1';
		const port = uci.get_first('smartdns', 'smartdns', 'port') || '53';
		const cacheSize = uci.get_first('smartdns', 'smartdns', 'cache_size') || '-';
		const upstreams = uci.get('smartdns', 'smartdns', 'server') || [];
		const servers = (Array.isArray(upstreams) ? upstreams : [upstreams]).filter(Boolean);

		const body = E('div', { class: 'cbi-section' });
		const head = E('div');
		head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;';
		const title = el('h2', '', 'SmartDNS 面板');
		title.style.cssText = 'margin:0;font-size:18px;font-weight:700;';
		head.appendChild(title);
		const tools = E('div');
		tools.style.cssText = 'display:flex;gap:8px;align-items:center;';
		const badge = el('span', 'badge', running ? '运行中' : (enabled ? '未运行' : '已禁用'));
		badge.style.cssText = 'padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;color:#fff;' +
			'background:' + (running ? '#16a34a' : '#dc2626') + ';';
		tools.appendChild(badge);
		const btn = el('button', 'cbi-button cbi-button-action', '重启 SmartDNS');
		btn.addEventListener('click', function() {
			ui.showModal('重启 SmartDNS', [
				E('p', {}, '确定重启 smartdns 服务？'),
				E('div', { class: 'right' }, [
					E('button', { class: 'cbi-button', click: ui.hideModal }, '取消'),
					E('button', {
						class: 'cbi-button cbi-button-action',
						click: function() {
							ui.hideModal();
							callRestart().then(function() { view.overlay(); poll.poll(); });
						}
					}, '确定')
				])
			]);
		});
		tools.appendChild(btn);
		head.appendChild(tools);
		body.appendChild(head);

		const sub = el('div', '', '轻量 LuCI 面板 · 通过 ubus/rpcd 读取状态与日志 · 不监听 6080 端口');
		sub.style.cssText = 'font-size:12px;opacity:.6;margin:6px 0 14px;';
		body.appendChild(sub);

		const cards = E('div');
		cards.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;';
		const hitRate = stats.cache_hit_rate != null ? stats.cache_hit_rate : '-';
		cards.appendChild(statCard('查询日志行', stats.lines != null ? stats.lines : 0, '', '#394eff'));
		cards.appendChild(statCard('缓存命中', stats.cache_hits != null ? stats.cache_hits : 0, '', '#16a34a'));
		cards.appendChild(statCard('命中率', hitRate, hitRate !== '-' ? '%' : '', '#0891b2'));
		cards.appendChild(statCard('错误/警告', stats.errors != null ? stats.errors : 0, '', '#dc2626'));
		cards.appendChild(statCard('监听端口', port, '', '#7c3aed'));
		body.appendChild(cards);

		const s1 = section('查询日志按小时分布');
		const hours = stats.hours || [], counts = stats.hour_counts || [];
		if (counts.length) {
			s1.appendChild(chartSVG(counts, hours, 'var(--onu-brand,#394eff)'));
		} else {
			s1.appendChild(el('div', '', '暂无日志统计（开启 smartdns 日志后自动显示）')).style.cssText =
				'font-size:12px;opacity:.6;padding:18px 0;';
		}
		body.appendChild(s1);

		const s2 = section('上游 DNS 与缓存');
		const grid = E('div');
		grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;';
		const c1 = el('div');
		c1.style.cssText = 'padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:8px;';
		c1.appendChild(el('div', '', '上游服务器 (' + servers.length + ')')).style.cssText =
			'font-size:12px;font-weight:600;margin-bottom:6px;';
		const ul = E('ul');
		ul.style.cssText = 'margin:0;padding-left:18px;font-size:12px;line-height:1.7;';
		(servers.length ? servers : ['未配置（使用系统默认）']).forEach(function(s) {
			ul.appendChild(E('li', {}, s));
		});
		c1.appendChild(ul);
		grid.appendChild(c1);
		const c2 = el('div');
		c2.style.cssText = 'padding:10px 12px;border:1px solid var(--border,#e5e7eb);border-radius:8px;';
		c2.appendChild(el('div', '', '运行参数')).style.cssText =
			'font-size:12px;font-weight:600;margin-bottom:6px;';
		const info = E('div');
		info.style.cssText = 'font-size:12px;line-height:1.8;opacity:.85;';
		info.appendChild(E('div', {}, '缓存大小: ' + cacheSize));
		info.appendChild(E('div', {}, '审计日志: ' + (uci.get_first('smartdns', 'smartdns', 'enable_audit_log') === '1' ? '已开启' : '关闭')));
		info.appendChild(E('div', {}, '日志文件: ' + (stats.log_file || '-')));
		c2.appendChild(info);
		grid.appendChild(c2);
		s2.appendChild(grid);
		body.appendChild(s2);

		const s3 = section('最近日志');
		const pre = el('pre', '', (stats.tail || []).join('\n') || '暂无日志');
		pre.style.cssText = 'margin:0;padding:10px;border-radius:8px;background:var(--onu-bg-canvas,#f4f6fb);' +
			'font-size:11px;line-height:1.5;max-height:220px;overflow:auto;white-space:pre-wrap;';
		s3.appendChild(pre);
		body.appendChild(s3);

		poll.add(function() {
			return callStats().then(function(st) {
				if (!st)
					return;
				const h = st.hours || [], c = st.hour_counts || [];
				const chart = s1.querySelector('svg');
				if (chart && c.length)
					chart.replaceWith(chartSVG(c, h, 'var(--onu-brand,#394eff)'));
				pre.textContent = (st.tail || []).join('\n') || '暂无日志';
				const cards2 = body.querySelectorAll('.lite-value');
				const vals = [st.lines || 0, st.cache_hits || 0,
					st.cache_hit_rate != null ? st.cache_hit_rate : '-', st.errors || 0];
				cards2.forEach(function(n, i) {
					if (vals[i] != null)
						n.firstChild ? (n.childNodes[0].textContent = String(vals[i])) : (n.textContent = String(vals[i]));
				});
			});
		}, 15);

		return body;
	}
});

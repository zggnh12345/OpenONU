'use strict';
'require fs';
'require uci';
'require rpc';
'require poll';
'require ui';
'require view';

/* 轻量 SmartDNS 仪表盘（布局对照官方 smartdns-webui）：
 * 6 张彩色指标卡 + 24 小时/14 天折线图 + 客户端/域名 TOP 表。
 * 数据来自 audit log（ubus/rpcd 读取），无 smartdns-ui.so / wwwroot。 */

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: ['name'],
	expect: { '': {} }
});

const callStats = function() {
	return fs.exec('/usr/libexec/smartdns-call', ['stats']).then(function(res) {
		if (res.code !== 0)
			throw new Error(res.stderr || 'stats failed');
		try { return JSON.parse(res.stdout || '{}'); }
		catch (e) { throw new Error('统计数据格式错误'); }
	});
};

const callRestart = function() {
	return fs.exec('/etc/init.d/smartdns', ['restart']);
};

function el(tag, cls, text) {
	/* E() 两参数+字符串会被当作文本内容，必须用对象形式显式传 class */
	const n = E(tag, { 'class': cls || '' });
	if (text != null)
		n.textContent = String(text);
	return n;
}

/* 官方 metrics-card 风格：彩色底 + 图标 + 大数值 */
const CARD_TONES = {
	brand: '#394eff', blocked: '#dc2626', qps: '#0891b2',
	rate: '#16a34a', cache: '#7c3aed', time: '#d97706'
};

function icon(name) {
	const NS = 'http://www.w3.org/2000/svg';
	const paths = {
		globe: 'M12 2a10 10 0 100 20 10 10 0 000-20zm0 0c3 3.5 3 16.5 0 20M2.5 9h19M2.5 15h19',
		block: 'M12 2a10 10 0 100 20 10 10 0 000-20zM5.5 5.5l13 13',
		speed: 'M12 14l4-6M4 20a9 9 0 0116 0M12 21a2 2 0 100-4 2 2 0 000 4z',
		hit: 'M12 2a10 10 0 100 20 10 10 0 000-20zM8 12l3 3 5-6',
		mem: 'M4 6h16v9H4zM7 15v3M11 15v3M15 15v3M4 10h16',
		timer: 'M12 8v5l3 2M12 3a9 9 0 100 18 9 9 0 000-18z'
	};
	const svg = document.createElementNS(NS, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.style.cssText = 'width:20px;height:20px;fill:none;stroke:#fff;stroke-width:1.8;' +
		'stroke-linecap:round;stroke-linejoin:round;opacity:.85;';
	const p = document.createElementNS(NS, 'path');
	p.setAttribute('d', paths[name] || paths.globe);
	svg.appendChild(p);
	return svg;
}

function statCard(title, value, sub, tone, iconName) {
	const c = el('div', 'cbi-section-card lite-card');
	c.style.cssText = 'flex:1 1 150px;min-width:150px;padding:12px 14px;border-radius:12px;' +
		'color:#fff;background:' + tone + ';';
	const head = el('div');
	head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:8px;';
	head.appendChild(el('div', 'lite-label', title)).style.cssText =
		'font-size:12px;opacity:.9;';
	head.appendChild(icon(iconName));
	c.appendChild(head);
	const v = el('div', 'lite-value', value);
	v.style.cssText = 'font-size:26px;font-weight:700;line-height:1.15;margin-top:6px;';
	c.appendChild(v);
	if (sub) {
		const s = el('div', 'lite-sub', sub);
		s.style.cssText = 'font-size:11px;opacity:.85;margin-top:4px;';
		c.appendChild(s);
	}
	return c;
}

/* 折线图（近似官方 Chart.js Line） */
function lineChart(labels, values, color, h) {
	const NS = 'http://www.w3.org/2000/svg';
	h = h || 170;
	const w = 660, pad = { l: 34, r: 10, t: 12, b: 22 };
	const n = Math.max(values.length, 1);
	const max = Math.max.apply(null, values.concat([1]));
	const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
	const svg = document.createElementNS(NS, 'svg');
	svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
	svg.style.cssText = 'width:100%;height:' + h + 'px;display:block;';
	for (let i = 0; i <= 3; i++) {
		const y = pad.t + ih * i / 3;
		const ln = document.createElementNS(NS, 'line');
		ln.setAttribute('x1', pad.l); ln.setAttribute('x2', w - pad.r);
		ln.setAttribute('y1', y); ln.setAttribute('y2', y);
		ln.setAttribute('stroke', 'currentColor'); ln.setAttribute('opacity', '.1');
		svg.appendChild(ln);
		const tx = document.createElementNS(NS, 'text');
		tx.setAttribute('x', pad.l - 4); tx.setAttribute('y', y + 3);
		tx.setAttribute('font-size', '9'); tx.setAttribute('text-anchor', 'end');
		tx.setAttribute('fill', 'currentColor'); tx.setAttribute('opacity', '.5');
		tx.textContent = Math.round(max * (3 - i) / 3);
		svg.appendChild(tx);
	}
	const step = iw / Math.max(n - 1, 1);
	const pts = values.map(function(v, i) {
		return [ pad.l + i * step, pad.t + ih - (v / max) * ih ];
	});
	let d = '';
	pts.forEach(function(p, i) { d += (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); });
	const area = document.createElementNS(NS, 'path');
	area.setAttribute('d', d + 'L' + (pad.l + iw) + ' ' + (pad.t + ih) + 'L' + pad.l + ' ' + (pad.t + ih) + 'Z');
	area.setAttribute('fill', color); area.setAttribute('opacity', '.12');
	svg.appendChild(area);
	const line = document.createElementNS(NS, 'path');
	line.setAttribute('d', d);
	line.setAttribute('fill', 'none'); line.setAttribute('stroke', color);
	line.setAttribute('stroke-width', '2');
	svg.appendChild(line);
	pts.forEach(function(p, i) {
		const dot = document.createElementNS(NS, 'circle');
		dot.setAttribute('cx', p[0]); dot.setAttribute('cy', p[1]);
		dot.setAttribute('r', 2.5); dot.setAttribute('fill', color);
		const t = document.createElementNS(NS, 'title');
		t.textContent = (labels[i] || '') + ': ' + values[i];
		dot.appendChild(t);
		svg.appendChild(dot);
	});
	labels.forEach(function(lb, i) {
		const every = Math.max(1, Math.ceil(n / 8));
		if (i % every !== 0 && i !== n - 1)
			return;
		const t = document.createElementNS(NS, 'text');
		t.setAttribute('x', pad.l + i * step);
		t.setAttribute('y', h - 6);
		t.setAttribute('font-size', '9'); t.setAttribute('text-anchor', 'middle');
		t.setAttribute('fill', 'currentColor'); t.setAttribute('opacity', '.55');
		t.textContent = lb || '';
		svg.appendChild(t);
	});
	return svg;
}

function section(title, node) {
	const s = el('div', 'cbi-section');
	s.style.cssText = 'margin-top:14px;padding:12px 14px;border-radius:12px;' +
		'background:var(--onu-bg-surface,#fff);border:1px solid var(--border,#e5e7eb);';
	s.appendChild(el('h3', '', title)).style.cssText =
		'margin:0 0 10px;font-size:14px;font-weight:600;';
	if (node)
		s.appendChild(node);
	return s;
}

function topTable(rows, firstCol, emptyText) {
	const t = E('table', { class: 'table' });
	t.style.cssText = 'width:100%;font-size:12.5px;border-collapse:collapse;';
	const tr1 = E('tr');
	[firstCol, '次数'].forEach(function(h) {
		const th = el('th', '', h);
		th.style.cssText = 'text-align:left;padding:6px 8px;opacity:.6;font-weight:600;';
		tr1.appendChild(th);
	});
	t.appendChild(tr1);
	if (!rows || !rows.length) {
		const tr = E('tr');
		const td = el('td', '', emptyText);
		td.setAttribute('colspan', '2');
		td.style.cssText = 'padding:10px 8px;opacity:.6;';
		tr.appendChild(td);
		t.appendChild(tr);
		return t;
	}
	rows.forEach(function(r) {
		const tr = E('tr');
		tr.style.cssText = 'border-top:1px solid var(--border,#eee);';
		const td1 = el('td', '', r[0]);
		td1.style.cssText = 'padding:6px 8px;word-break:break-all;';
		const td2 = el('td', '', r[1]);
		td2.style.cssText = 'padding:6px 8px;white-space:nowrap;';
		tr.appendChild(td1); tr.appendChild(td2);
		t.appendChild(tr);
	});
	return t;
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
		const cacheSize = uci.get_first('smartdns', 'smartdns', 'cache_size') || '默认';

		const body = E('div', { class: 'cbi-section' });
		const head = E('div');
		head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;';
		head.appendChild(el('h2', '', 'SmartDNS 面板')).style.cssText =
			'margin:0;font-size:18px;font-weight:700;';
		const tools = E('div');
		tools.style.cssText = 'display:flex;gap:8px;align-items:center;';
		const badge = el('span', 'badge', running ? '运行中' : (enabled ? '未运行' : '已禁用'));
		badge.style.cssText = 'padding:4px 10px;border-radius:999px;font-size:12px;font-weight:600;color:#fff;' +
			'background:' + (running ? '#16a34a' : '#dc2626') + ';';
		tools.appendChild(badge);
		const mkBtn = function(label, fn) {
			const b = el('button', 'cbi-button cbi-button-action', label);
			b.style.cssText = 'border:1px solid var(--border,#ddd);border-radius:8px;padding:7px 14px;font-size:13px;cursor:pointer;';
			b.addEventListener('click', function() {
				ui.showModal(label, [
					E('p', {}, label + '，确定继续？'),
					E('div', { class: 'right' }, [
						E('button', { class: 'cbi-button', click: ui.hideModal }, '取消'),
						E('button', {
							class: 'cbi-button cbi-button-action',
							click: function() {
								ui.hideModal();
								fn().then(function() { poll.poll(); });
							}
						}, '确定')
					])
				]);
			});
			return b;
		};
		tools.appendChild(mkBtn('清空缓存（重启服务）', callRestart));
		tools.appendChild(mkBtn('重启 SmartDNS', callRestart));
		head.appendChild(tools);
		body.appendChild(head);

		const sub = el('div', '', '布局对照官方 smartdns-webui · 数据来自审计日志 · 不监听 6080 端口');
		sub.style.cssText = 'font-size:12px;opacity:.6;margin:6px 0 14px;';
		body.appendChild(sub);

		/* 6 张指标卡（对照官方 MetricsCards） */
		const cards = E('div');
		cards.style.cssText = 'display:flex;gap:10px;flex-wrap:wrap;';
		const c1 = statCard('总查询数', stats.total || 0, '', CARD_TONES.brand, 'globe');
		const c2 = statCard('拦截数', stats.blocked || 0, '', CARD_TONES.blocked, 'block');
		const c3 = statCard('每秒查询', stats.qps || 0, '', CARD_TONES.qps, 'speed');
		const c4 = statCard('缓存命中率', (stats.hit_rate != null ? stats.hit_rate : 0) + '%', '', CARD_TONES.rate, 'hit');
		const c5 = statCard('缓存条目', cacheSize, '重启后清空', CARD_TONES.cache, 'mem');
		const c6 = statCard('平均耗时', (stats.avg_time != null ? stats.avg_time : 0) + ' ms', '', CARD_TONES.time, 'timer');
		[c1, c2, c3, c4, c5, c6].forEach(function(x) { cards.appendChild(x); });
		body.appendChild(cards);

		/* 空数据提示 */
		const emptyHint = el('div', 'lite-empty', '暂无审计数据：审计日志未开启或为空。开启后统计自动显示。');
		emptyHint.style.cssText = 'display:none;margin-top:12px;padding:10px 14px;border-radius:10px;font-size:12.5px;' +
			'background:var(--onu-bg-surface,#fff);border:1px solid var(--border,#e5e7eb);opacity:.75;';
		body.appendChild(emptyHint);

		/* 图表区（对照官方 Hourly / Daily Query Count） */
		const chartHour = lineChart(stats.hours || [], stats.hour_counts || [], CARD_TONES.brand);
		body.appendChild(section('最近 24 小时查询量', chartHour));
		const chartDay = lineChart(stats.days || [], stats.day_counts || [], CARD_TONES.qps);
		body.appendChild(section('最近 14 天查询量', chartDay));

		/* TOP 表（对照官方 Top Clients / Top Domains） */
		const grid = E('div');
		grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:14px;';
		const g1 = section('客户端 TOP 20', topTable(stats.top_clients || [], '客户端', '暂无数据'));
		const g2 = section('域名 TOP 20', topTable(stats.top_domains || [], '域名', '暂无数据'));
		grid.appendChild(g1); grid.appendChild(g2);
		body.appendChild(grid);

		const self = this;
		poll.add(function() {
			return callStats().then(function(st) {
				if (!st)
					return;
				self.update(body, st, chartHour, chartDay);
			});
		}, 15);

		return body;
	},

	update: function(body, st, chartHour, chartDay) {
		const vals = [
			[st.total || 0], [st.blocked || 0], [st.qps || 0],
			[(st.hit_rate != null ? st.hit_rate : 0) + '%'],
			[null], [(st.avg_time != null ? st.avg_time : 0) + ' ms']
		];
		const nodes = body.querySelectorAll('.lite-value');
		for (let i = 0; i < nodes.length && i < vals.length; i++) {
			if (vals[i][0] != null)
				nodes[i].textContent = String(vals[i][0]);
		}
		const eh = body.querySelector('.lite-empty');
		const hasData = (st.total || 0) > 0;
		if (eh)
			eh.style.display = hasData ? 'none' : 'block';
		if (!hasData)
			return;
		const ch = lineChart(st.hours || [], st.hour_counts || [], CARD_TONES.brand);
		chartHour.replaceWith(ch);
		chartHour = ch;
		const cd = lineChart(st.days || [], st.day_counts || [], CARD_TONES.qps);
		chartDay.replaceWith(cd);
		chartDay = cd;
	}
});

// Reads a snapshot selected on this device. No document or script from the file is executed.
window.PH_QDS_IO = (() => {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const maxJsonBytes = 128 * 1024 * 1024;
  async function fromZip(file) {
    const tailOffset = Math.max(0, file.size - 65557);
    const tail = new DataView(await file.slice(tailOffset).arrayBuffer());
    let end = tail.byteLength - 22;
    for (; end >= 0; end--) {
      if (tail.getUint32(end, true) === 0x06054b50 &&
          end + 22 + tail.getUint16(end + 20, true) === tail.byteLength) break;
    }
    if (end < 0) throw new Error('压缩包不完整，请重新选择原始业务快照。');
    const count = tail.getUint16(end + 10, true);
    const offset = tail.getUint32(end + 16, true);
    const size = tail.getUint32(end + 12, true);
    if (offset + size > tailOffset + end || size > 32 * 1024 * 1024) throw new Error('无法读取压缩包目录。');
    const central = new Uint8Array(await file.slice(offset, offset + size).arrayBuffer());
    const directory = new DataView(central.buffer);
    let entry = null;
    for (let i = 0, at = 0; i < count; i++) {
      if (at + 46 > central.length || directory.getUint32(at, true) !== 0x02014b50) throw new Error('压缩包目录无效。');
      const nameLength = directory.getUint16(at + 28, true);
      const next = at + 46 + nameLength + directory.getUint16(at + 30, true) + directory.getUint16(at + 32, true);
      if (next > central.length) throw new Error('压缩包目录不完整。');
      const name = decoder.decode(central.subarray(at + 46, at + 46 + nameLength));
      if (name === 'snapshot.json') {
        if (entry) throw new Error('压缩包包含多个 snapshot.json。');
        entry = {
          flags: directory.getUint16(at + 8, true), method: directory.getUint16(at + 10, true),
          compressed: directory.getUint32(at + 20, true), raw: directory.getUint32(at + 24, true),
          start: directory.getUint32(at + 42, true),
        };
      }
      at = next;
    }
    if (!entry) throw new Error('该压缩包缺少菲律宾质量反馈圈的 snapshot.json。');
    if (entry.flags & 1 || entry.raw > maxJsonBytes || entry.start + 30 > offset ||
        (entry.method === 0 && entry.compressed !== entry.raw)) throw new Error('快照已加密、过大或损坏。');
    const header = new DataView(await file.slice(entry.start, entry.start + 30).arrayBuffer());
    if (header.getUint32(0, true) !== 0x04034b50) throw new Error('快照条目无效。');
    const start = entry.start + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    if (start + entry.compressed > offset) throw new Error('快照数据不完整。');
    const part = file.slice(start, start + entry.compressed);
    let data;
    if (entry.method === 0) data = new Uint8Array(await part.arrayBuffer());
    else if (entry.method === 8 && typeof DecompressionStream === 'function') {
      const reader = part.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      data = new Uint8Array(entry.raw);
      let used = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (used + value.byteLength > data.length) throw new Error('快照大小校验失败。');
          data.set(value, used);
          used += value.byteLength;
        }
      } catch (err) { await reader.cancel().catch(() => {}); throw err; }
      if (used !== entry.raw) throw new Error('快照数据不完整。');
    } else throw new Error('当前浏览器无法读取此压缩格式，请解压后选择 snapshot.json。');
    if (data.length !== entry.raw) throw new Error('快照数据长度不符。');
    return decoder.decode(data);
  }
  async function readFile(file) {
    if (!file || !file.size) throw new Error('请选择有效的快照文件。');
    let json;
    if (/\.zip$/i.test(file.name)) json = await fromZip(file);
    else {
      if (file.size > maxJsonBytes * 2) throw new Error('文件过大，请选择压缩包中的 snapshot.json。');
      const text = await file.text();
      if (/\.html?$/i.test(file.name)) {
        const embedded = /<script\b(?=[^>]*\bid=["']ph-qds-original-snapshot["'])[^>]*>([\s\S]*?)<\/script>/i.exec(text);
        if (!embedded) throw new Error('此 HTML 未包含菲律宾质量反馈圈快照。');
        json = embedded[1];
      } else if (/\.json$/i.test(file.name)) json = text;
      else throw new Error('请选择配套的 ZIP、HTML 或 JSON 文件。');
    }
    const data = JSON.parse(json.replace(/^\uFEFF/, ''));
    if (!data || data.mode !== 'snapshot' || !Array.isArray(data.fields) || !Array.isArray(data.rows) ||
        !data.pages || typeof data.pages !== 'object' || Array.isArray(data.pages) || !data.capturedAt)
      throw new Error('此文件缺少菲律宾质量反馈圈的快照标识或业务数据。');
    return data;
  }
  return Object.freeze({ readFile });
})();

(() => {
  'use strict';

  const root = document.getElementById('app');
  const initialData = window.PH_QDS_DATA;
  const demoData = window.PH_QDS_DEMO || (initialData?.mode !== 'snapshot' ? initialData : null);
  const sourcePreference = 'source.' + (initialData?.mode === 'snapshot' ? 'local.' + initialData.capturedAt : 'public');
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
  const getText = value => Array.isArray(value) ? value.map(getText).join('、')
    : value == null ? '' : typeof value === 'object' ? String(value.label ?? value.name ?? value.value ?? '') : String(value);
  const local = {
    get(key) { try { return localStorage.getItem(`ph-qds.v1.${key}`); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(`ph-qds.v1.${key}`, value); } catch { /* Private browsing can disable storage. */ } }
  };

  const state = {
    data: initialData, page: '', tab: '', pageNo: 1, pageSize: 10,
    query: {}, selection: new Set(), modal: null, collapsed: false, mobileOpen: false,
    groupState: {}, hiddenColumns: {}, notice: ''
  };
  let focusReturn = null;
  let noticeTimer;
  let databasePromise;
  let editQueue = Promise.resolve();
  let editsVersion = 0;
  let localEdits = Object.create(null);

  function database() {
    if (!databasePromise) databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('ph-qds-offline-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('records');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('请关闭其他正在使用原型的页面后重试。'));
    });
    return databasePromise;
  }

  async function fromStorage(key) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const request = db.transaction('records').objectStore('records').get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function toStorage(key, value) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('records', 'readwrite');
      transaction.objectStore('records').put(value, key);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  function columns(fields) {
    return (fields || []).map((field, index) => typeof field === 'string'
      ? {key: field, label: field, index}
      : {...field, key: field.key ?? field.label, label: field.label ?? field.key, index});
  }

  function cell(row, col) {
    return getText(Array.isArray(row) ? row[col.index] : row[col.key] ?? row[col.label]);
  }

  const feedbackSections = [
    ['基本信息',['问题来源','客户','产品','审核人']],
    ['异常描述',['提报人','快速反应','紧急程度','责任担当','What 发生问题','Why 标准是什么/实际是什么','重复发生','When 发生时间','How many 严重程度/发生不良率','Batch information 发生批次号','Other information 其他信息补充','Where 发生地点','订单数量','抽检数量','不良数量','不良率(%)','附件']],
    ['紧急围堵',['紧急围堵']],
    ['原因分析',['发生原因','流出原因']]
  ];
  const measureFields = ['再发防止对策','流出防止对策','完成进度','责任部门','责任人','计划完成时间','实际完成时间','对策附件'];
  const modalOnlyFields = new Set(['订单数量','抽检数量','不良数量','不良率(%)','紧急围堵']);
  const descriptionFields = [
    ['What 发生问题','What发生问题'],['Why 标准是什么/实际是什么','Why标准是什么/实际是什么'],
    ['When 发生时间','When发生时间'],['How many 严重程度/发生不良率','How many严重程度/发生不良率'],
    ['Batch information 发生批次号','Batch information发生批次号'],
    ['Other information 其他信息补充','Other information其他信息补充'],['Where 发生地点','Where发生地点']
  ];
  const requiredFeedbackFields = new Set([
    '问题来源','产品','审核人','快速反应','紧急程度','What 发生问题','Why 标准是什么/实际是什么','重复发生',
    'When 发生时间','How many 严重程度/发生不良率','Batch information 发生批次号','Where 发生地点',
    '订单数量','抽检数量','不良数量','不良率(%)'
  ]);
  const approverFields = ['物料名称','第一级审批人','第二级审批人','第三级审批人','班次'];
  const importHeader = ['产品名称','一级审批人工号','一级审批人姓名','二级审批人工号','二级审批人姓名','三级审批人工号','三级审批人姓名','班次'];
  const fbKey = label => String(label).normalize('NFKC').replace(/[\s（）():/％%]/g,'').toLowerCase();
  const cnKey = label => String(label).normalize('NFKC').replace(/[^\u3400-\u9fff]/g,'');
  const sameField=(a,b)=>fbKey(a)===fbKey(b) || (Boolean(cnKey(a)) && cnKey(a)===cnKey(b));
  const aliases = {
    'What 发生问题':['What','发生问题','问题现象'], 'Why 标准是什么/实际是什么':['Why','标准与实际','标准是什么'],
    'When 发生时间':['When','发生时间'], 'How many 严重程度/发生不良率':['How many','严重程度'],
    'Batch information 发生批次号':['Batch information','发生批次号','批次信息'], 'Other information 其他信息补充':['Other information','其他信息补充'],
    'Where 发生地点':['Where','发生地点'], '附件':['问题附件名称','问题附件'], '提报人':['创建人'], '问题来源':['LOOP'],
    '责任人':['对策责任人'], '发生原因':['制造原因'], '不良率(%)':['不良率']
  };
  const multilineFields = new Set(['What 发生问题','Why 标准是什么/实际是什么','How many 严重程度/发生不良率','Other information 其他信息补充','紧急围堵','发生原因','流出原因','再发防止对策','流出防止对策','完成进度']);
  function isFeedback(page) {
    return page.kind === 'feedback' || /菲律宾质量反馈|Philippine Quality Feedback/i.test(page.title || '');
  }
  function isApprovers(page) {return /审批人配置|Approve personnel allocation/i.test(page.title || '') || page.kind==='approvers';}
  function recordMap(table, row) {
    if (!row) return {};
    const record = Array.isArray(row) ? {} : {...row};
    for (const col of table.fields) record[col.label] = cell(row,col);
    const codeColumn=table.fields.find(col=>['问题编码','问题编号'].some(key=>sameField(key,col.label)));
    const details=codeColumn ? table.page.detailsByCode?.[cell(row,codeColumn)] : null;
    if (details && typeof details==='object') {
      // Preserve a locally revised field when the original details supply the same label.
      for (const [key,value] of Object.entries(details)) {
        const locallySet = !Array.isArray(row) && Object.hasOwn(row,key);
        if (!locallySet && (record[key] == null || record[key] === '')) record[key]=value;
      }
    }
    if (row.detail && typeof row.detail==='object') Object.assign(record,row.detail);
    if (Array.isArray(row.details)) for (const detail of row.details) record[detail.label] = detail.value;
    return record;
  }
  function recordValue(record, label) {
    const names = [label,...(aliases[label] || [])];
    for (const name of names) if (record[name] != null && record[name] !== '') return getText(record[name]);
    const name = Object.keys(record).find(key => names.some(alias => sameField(key,alias)));
    return name ? getText(record[name]) : '';
  }
  function feedbackFormField(label, value, options, readOnly, disabled = false, required = false) {
    const name = escape(label), val = escape(value);
    const wide = multilineFields.has(label) || label==='附件';
    const requirement = required ? ' required' : '';
    let control;
    if (readOnly) control=`<div class="view-value">${val || '—'}</div>`;
    else if (label.includes('附件')) control=`<span class="attachment-field">${val ? `<small>${val}</small>` : ''}<input type="file" name="${name}" multiple><small>附件仅记录文件名</small></span>`;
    else if (options?.length) {
      const choices = options.map(x=>getText(x));
      if (value && !choices.includes(value)) choices.unshift(value);
      control=`<select name="${name}"${requirement}${disabled?' disabled':''}><option value="">请选择</option>${choices.map(opt=>`<option value="${escape(opt)}" ${opt===value?'selected':''}>${escape(opt)}</option>`).join('')}</select>`;
    } else if (multilineFields.has(label)) control=`<textarea rows="2" name="${name}"${requirement} ${disabled?'readonly':''}>${val}</textarea>`;
    else {
      const date=['When 发生时间','计划完成时间','实际完成时间'].includes(label);
      const numeric=['订单数量','抽检数量','不良数量','不良率(%)'].includes(label);
      const inputType=date && (!value || /^\d{4}-\d\d-\d\d$/.test(value)) ? 'date' : numeric && (!value || /^\d+(?:\.\d+)?$/.test(value)) ? 'number':'text';
      control=`<input type="${inputType}" name="${name}" value="${val}"${requirement} ${disabled?'readonly':''} ${inputType==='number'?' min="0" step="any"':''}>`;
    }
    return `<label class="field${wide?' field-wide':''}"><span>${required?'<b class="required">*</b> ':''}${name}</span>${control}</label>`;
  }
  function recordMeasures(table, row, record) {
    const saved = row?._measures || row?.measures || row?.countermeasures || record.measures;
    if (Array.isArray(saved)) return saved.map(m=>Array.isArray(m)?Object.fromEntries(measureFields.map((f,i)=>[f,m[i]])):{...m});
    if (!row) return [];
    const rowIndex=table.rows.indexOf(row);
    const group=issueGroups(table).find(indices=>indices.includes(rowIndex)) || [rowIndex];
    const records=group.map(index=>recordMap(table,table.rows[index]));
    const identifiers=['再发防止对策','流出防止对策','完成进度','计划完成时间','实际完成时间','责任人','对策附件'];
    const hasMeasure=item=>identifiers.some(f=>{
      const text=recordValue(item,f).trim();
      return text && !['/','—','-','--','无','无附件','[]','否'].includes(text);
    });
    return records.filter(hasMeasure).map(item=>Object.fromEntries(measureFields.map(f=>[f,recordValue(item,f)])));
  }
  function feedbackContent(table, modal) {
    const row=table.rows[modal.index];
    const current=recordMap(table,row);
    const record=modal.draft || current;
    const readOnly=modal.kind==='feedback-detail';
    let measures=modal.measures;
    if (!measures) measures=modal.measures=recordMeasures(table,row,current);
    const options=table.config.options || table.page.options || {};
    const user=state.data?.userLabel || (state.data?.mode==='demo' ? '演示用户' : '');
    const sections=feedbackSections.map(([title,labels])=>{
      const contents=labels.map(label => {
        let value=recordValue(record,label);
        if (readOnly && state.data?.mode==='snapshot' && !value && modalOnlyFields.has(label) && !Object.hasOwn(record,label)) {
          value='未采集';
        }
        if (label==='提报人' && modal.isNew && !value) value=user;
        return feedbackFormField(label,value,options[label],readOnly,label==='提报人'||label==='责任担当',modal.isNew && requiredFeedbackFields.has(label));
      }).join('');
      const sheet=title==='异常描述' ? `<section class="feedback-sheet"><strong>制程质量信息反馈表</strong>${button('sheet-view','全屏',{className:'btn'})}</section>` : '';
      return `<section class="form-section"><h3 class="section-title">${title}</h3><div class="form-grid">${contents}</div>${sheet}</section>`;
    }).join('');
    const headers=measureFields.map(f=>`<th>${escape(f)}</th>`).join('');
    const rows=measures.map((measure,i)=>`<tr>${measureFields.map(f=>`<td>${escape(recordValue(measure,f))}</td>`).join('')}<td>${readOnly?'':button('measure-edit','编辑',{value:i,className:'row-link'})}</td></tr>`).join('');
    return `<form id="ph-feedback-form" data-feedback-form class="feedback-form">${sections}</form><section class="form-section"><h3 class="section-title">改善对策</h3>${readOnly?'':button('measure-add','添加对策',{className:'btn primary'})}<div class="table-scroll"><table class="data-table action-grid"><thead><tr>${headers}<th>操作</th></tr></thead><tbody>${rows || '<tr><td colspan="9" class="empty">暂无数据</td></tr>'}</tbody></table></div></section>`;
  }

  function readFeedbackDraft() {
    const form = root.querySelector('[data-feedback-form]');
    if (!form || !state.modal) return;
    const draft = {...state.modal.draft};
    for (const [key,value] of new FormData(form)) {
      if (typeof value !== 'string') { if(value.name) draft[key]=[draft[key],value.name].filter(Boolean).join('、'); }
      else draft[key]=value;
    }
    state.modal.draft=draft;
  }

  function matureRecord(table, modal) {
    const values = {...modal.draft};
    const row=table.rows[modal.index], old=recordMap(table,row);
    for (const col of table.fields) {
      if (Object.hasOwn(values,col.key)) continue;
      const label=Object.keys(values).find(key=>sameField(col.label,key) || (aliases[key]||[]).some(alias=>sameField(alias,col.label)));
      if (label) values[col.key]=values[label];
    }
    const assignColumn=(labels,value)=>{
      const c=table.fields.find(col=>labels.some(label=>sameField(label,col.label)));
      if(c && !values[c.key] && !old[c.key]) values[c.key]=value;
    };
    if (modal.isNew) {
      const date=new Date();
      assignColumn(['问题编码','问题编号'],'LOCAL-'+date.getTime());
      assignColumn(['提报时间','创建时间'],date.toLocaleDateString('sv-SE'));
      assignColumn(['提报人','创建人'],state.data.userLabel || '演示用户');
    }
    values._measures=modal.measures || [];
    const changed = field => Object.hasOwn(values,field) && String(values[field]).replace(/\r\n/g,'\n')!==recordValue(old,field).replace(/\r\n/g,'\n');
    const draftValue = field => Object.hasOwn(values,field) ? values[field] : recordValue(old,field);
    if (modal.isNew || descriptionFields.some(([field])=>changed(field))) {
      const col=table.fields.find(c=>sameField(c.label,'异常描述') || sameField(c.label,'问题描述'));
      if (col) values[col.key]=descriptionFields.map(([field,label],i)=>(i+1)+'、'+label+':\n'+draftValue(field)).join('\n\n');
    }
    if (modal.isNew || ['发生原因','流出原因'].some(changed)) {
      const col=table.fields.find(c=>sameField(c.label,'原因分析'));
      if (col) values[col.key]=['发生原因','流出原因'].map(field=>field+':\n'+draftValue(field)).join('\n\n');
    }
    if(values._measures.length) {
      for (const col of table.fields) {const f=measureFields.find(field=>sameField(field,col.label)); if(f) values[col.key]=recordValue(values._measures[0],f);}
    }
    return values;
  }

  const pageEntries = () => Object.entries(state.data?.pages || {});
  const currentPage = () => state.data?.pages?.[state.page] || {};
  function tabOf(page) {
    return (page.tabs || []).find(tab => tab.id === state.tab);
  }

  function currentTable() {
    const page = currentPage();
    const tab = tabOf(page);
    const config = {...page, ...tab};
    const fields = columns(config.fields || state.data?.fields);
    const base = config.rows || state.data?.rows || [];
    const sourceKey = config.dataKey || state.page + '/' + state.tab;
    const patch = localEdits[sourceKey];
    let rows = patch ? base.map((row, index) => patch.changed?.[index] || row).concat(patch.added || []) : base;
    const codeField=fields.find(col=>sameField(col.label,'问题编码')||sameField(col.label,'问题编号'));
    if (isFeedback(page) && codeField && localEdits.sharedFeedback?.changes) {
      rows=rows.map(row=>{
        const values=localEdits.sharedFeedback.changes[cell(row,codeField)];
        if (!values) return row;
        const obj=Array.isArray(row)?Object.fromEntries(fields.map(f=>[f.key,cell(row,f)])):row;
        return {...obj,...values};
      });
    }
    const removedCodes=isFeedback(page)?new Set(localEdits.sharedFeedback?.removed || []):new Set();
    const removed=new Set(patch?.removed || []);
    if (removedCodes.size && codeField) rows.forEach((row,i)=>{if(removedCodes.has(cell(row,codeField))) removed.add(i);});
    return {page, config, fields, rows, sourceKey, baseCount:base.length, patch, removed, codeField};
  }

  function editStorageKey() {
    return 'edits.' + JSON.stringify([state.data?.mode,state.data?.capturedAt,state.data?.revision || '']);
  }

  function persistEdits() {
    const key = editStorageKey();
    const value = structuredClone(localEdits);
    editQueue = editQueue.then(() => toStorage(key, value)).catch(() => notify('修改已保留在当前页面，浏览器未能保存到本机。'));
  }

  async function loadEdits() {
    const token = ++editsVersion;
    const key=editStorageKey();
    localEdits = Object.create(null);
    try {
      await editQueue;
      const saved = await fromStorage(key);
      if (token === editsVersion && saved && typeof saved === 'object') {
        localEdits = saved;
      }
    } catch { /* A temporary browser can still run the simulation. */ }
    return token === editsVersion;
  }

  function button(action, label, options = {}) {
    return `<button type="button" class="${escape(options.className || 'btn')}" data-action="${escape(action)}"`
      + `${options.value == null ? '' : ` data-value="${escape(options.value)}"`}`
      + `${options.title ? ` title="${escape(options.title)}"` : ''}${options.disabled ? ' disabled' : ''}>${escape(label)}</button>`;
  }

  function notify(message) {
    state.notice = message;
    const box = root.querySelector('[data-notice]');
    if (box) { box.textContent = message; box.hidden = !message; }
    clearTimeout(noticeTimer);
    if (message) noticeTimer = setTimeout(() => notify(''), 4500);
  }

  function tabReset() {
    state.pageNo = 1;
    state.query = {};
    state.selection.clear();
  }

  function route(page, tab, updateUrl = true) {
    const available = state.data?.pages || {};
    if (!Object.hasOwn(available, page)) page = Object.keys(available)[0] || '';
    const tabs = available[page]?.tabs || [];
    if (!tabs.some(item => item.id === tab)) tab = tabs[0]?.id || '';
    tabReset();
    if (state.page!==page) state.pageSize=available[page]?.pageSize || (isApprovers(available[page] || {})?50:10);
    state.page = page;
    state.tab = tab;
    if (available[page]?.group) state.groupState[available[page].group]=true;
    state.mobileOpen = false;
    state.modal = null;
    if (updateUrl && page) {
      const hash = '#' + [page, tab].filter(Boolean).map(encodeURIComponent).join('/');
      if (location.hash !== hash) location.hash = hash;
    }
    render();
  }

  function readLocation() {
    try { return location.hash.slice(1).split('/').map(decodeURIComponent); }
    catch { return []; }
  }

  function filteredRows(table) {
    let entries = table.rows.map((row, index) => ({row, index})).filter(entry=>!table.removed.has(entry.index));
    for (const [key, input] of Object.entries(state.query)) {
      if (!input) continue;
      const col = table.fields.find(item => item.key === key || sameField(item.label,key));
      const search = input.trim().toLocaleLowerCase();
      entries = entries.filter(({row}) => (col ? cell(row,col) : key==='*' ? table.fields.map(field=>cell(row,field)).join(' ') : '').toLocaleLowerCase().includes(search));
    }
    return entries;
  }

  function issueGroups(table) {
    let starts = table.config.groupStarts;
    if (!Array.isArray(starts) && Array.isArray(table.config.groups)) {
      starts = table.config.groups.map(group=>Array.isArray(group)?group[0]:group.start);
    }
    if (!Array.isArray(starts) || !starts.length) {
      const code = table.fields.find(col=>['问题编码','问题编号'].some(key=>sameField(key,col.label)));
      if (code && isFeedback(table.page) && table.config.total && table.config.total!==table.baseCount) {
        let last='';
        const inferred=[];
        table.rows.slice(0,table.baseCount).forEach((row,index)=>{
          const value=cell(row,code);
          if(index===0 || value && value!==last) inferred.push(index);
          if(value) last=value;
        });
        if (inferred.length===Number(table.config.total)) starts=inferred;
      }
    }
    if (!Array.isArray(starts) || !starts.length) return table.rows.map((row,index)=>[index]);
    const boundaries=[...new Set(starts.map(Number).filter(i=>Number.isInteger(i)&&i>=0&&i<table.baseCount))].sort((a,b)=>a-b);
    if (boundaries[0]!==0 && table.baseCount) boundaries.unshift(0);
    for (let index=table.baseCount;index<table.rows.length;index++) boundaries.push(index);
    return boundaries.map((start,index)=>Array.from({length:(boundaries[index+1]??table.rows.length)-start},(_,i)=>i+start));
  }

  function pageItems(table, entries) {
    const groups=issueGroups(table);
    const matches=new Set(entries.map(entry=>entry.index));
    const visible=groups.filter(group=>!table.removed.has(group[0]) && group.some(index=>matches.has(index)));
    const lastPage=Math.max(1,Math.ceil(visible.length/state.pageSize));
    state.pageNo=Math.min(lastPage,Math.max(1,state.pageNo));
    const slice=visible.slice((state.pageNo-1)*state.pageSize,state.pageNo*state.pageSize);
    const list=slice.flatMap(group=>group.map(index=>({row:table.rows[index],index,leader:group[0]})));
    const total=!Object.values(state.query).some(Boolean) && table.config.total!=null ? Number(table.config.total)+(table.patch?.added?.length||0)-groups.filter(group=>table.removed.has(group[0])).length : visible.length;
    return {lastPage,list,total,groups:slice};
  }

  function downloadBlob(blob,name) {
    const url=URL.createObjectURL(blob), link=document.createElement('a');
    link.href=url; link.download=name; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  // A minimal OOXML workbook. All business strings are inline text cells, including IDs
  // with leading zeroes and strings that would otherwise be interpreted as formulas.
  function xlsx(rows, layout) {
    const enc=new TextEncoder();
    const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const pack='http://schemas.openxmlformats.org/package/2006';
    const textXml=value=>escape(String(value??'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,''));
    function letters(n) {
      let name='';
      for (n++;n>0;n=Math.floor((n-1)/26)) name=String.fromCharCode(65+(n-1)%26)+name;
      return name;
    }
    const sheet=rows.map((row,i)=>{
      const height=layout ? ` ht="${layout.heights[i]}" customHeight="1"` : '';
      const cells=row.map((val,j)=>{
        const address=letters(j)+(i+1);
        const style=layout ? ` s="${address==='B1'?2:1}"` : '';
        return `<c r="${address}"${style} t="inlineStr"><is><t xml:space="preserve">${textXml(val)}</t></is></c>`;
      }).join('');
      return `<row r="${i+1}"${height}>${cells}</row>`;
    }).join('');
    const styleType=layout ? '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' : '';
    const styleRel=layout ? `<Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/>` : '';
    const colWidths=layout ? '<cols><col min="1" max="1" width="3" customWidth="1"/><col min="2" max="23" width="7.5" customWidth="1"/></cols>' : '';
    const merges=layout ? `<mergeCells count="${layout.merges.length}">${layout.merges.map(ref=>`<mergeCell ref="${ref}"/>`).join('')}</mergeCells>` : '';
    const files={
      '[Content_Types].xml':`<Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${styleType}</Types>`,
      '_rels/.rels':`<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      'xl/workbook.xml':`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${layout?'制程质量信息反馈表':'质量反馈'}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels':`<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>${styleRel}</Relationships>`,
      'xl/worksheets/sheet1.xml':`<worksheet xmlns="${main}">${colWidths}<sheetData>${sheet}</sheetData>${merges}</worksheet>`
    };
    if (layout) {
      const alignment='<alignment horizontal="center" vertical="center" wrapText="1"/>';
      files['xl/styles.xml']=`<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="18"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="0" borderId="1" applyBorder="1" applyAlignment="1">${alignment}</xf><xf fontId="1" borderId="1" applyFont="1" applyBorder="1" applyAlignment="1">${alignment}</xf></cellXfs></styleSheet>`;
    }
    const crcTable=Uint32Array.from({length:256},(_,i)=>{
      let crc=i;
      for(let k=0;k<8;k++) crc=(crc>>>1)^((crc&1)?0xedb88320:0);
      return crc>>>0;
    });
    const body=[], directory=[];
    let offset=0,centralSize=0;
    for (const [key,xml] of Object.entries(files)) {
      const name=enc.encode(key), bytes=enc.encode(xml);
      let crc=0xffffffff;
      for(const b of bytes) crc=crcTable[(crc^b)&255]^(crc>>>8);
      crc=(crc^0xffffffff)>>>0;
      const localHeader=new Uint8Array(30+name.length), centralHeader=new Uint8Array(46+name.length);
      const a=new DataView(localHeader.buffer),b=new DataView(centralHeader.buffer);
      a.setUint32(0,0x04034b50,true); a.setUint16(4,20,true); a.setUint16(12,33,true);
      a.setUint32(14,crc,true); a.setUint32(18,bytes.length,true); a.setUint32(22,bytes.length,true);
      a.setUint16(26,name.length,true); localHeader.set(name,30);
      b.setUint32(0,0x02014b50,true); b.setUint16(4,20,true); b.setUint16(6,20,true); b.setUint16(14,33,true);
      b.setUint32(16,crc,true); b.setUint32(20,bytes.length,true); b.setUint32(24,bytes.length,true);
      b.setUint16(28,name.length,true); b.setUint32(42,offset,true); centralHeader.set(name,46);
      body.push(localHeader,bytes); directory.push(centralHeader);
      offset+=localHeader.length+bytes.length; centralSize+=centralHeader.length;
    }
    const end=new Uint8Array(22),view=new DataView(end.buffer);
    view.setUint32(0,0x06054b50,true); view.setUint16(8,directory.length,true); view.setUint16(10,directory.length,true);
    view.setUint32(12,centralSize,true);view.setUint32(16,offset,true);
    return new Blob([...body,...directory,end],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  }
  const reportLayout = {
    heights:[96.75,41.25,36,36,27,128.25,42,27,147,27,111,27,117,36.75,48.75,57.75,99.75],
    merges:"B1:U1 B2:C2 D2:E2 F2:G2 H2:I2 J2:K2 L2:M2 N2:O2 P2:Q2 R2:S2 T2:U2 B3:C3 D3:E3 F3:G3 H3:I3 J3:K3 L3:M3 N3:O3 P3:Q3 R3:S3 T3:U3 B4:C4 D4:E4 F4:G4 H4:I4 J4:K4 L4:M4 N4:O4 P4:U4 B5:N5 P5:U5 B6:O6 P6:U6 B7:C7 D7:E7 F7:G7 H7:I7 J7:K7 L7:M7 N7:O7 P7:U7 B8:U8 B9:C9 D9:U9 B10:K10 L10:U10 B11:K11 L11:U11 B12:K12 L12:U12 B13:K13 L13:U13 B14:C14 E14:F14 H14:I14 J14:K14 L14:M14 O14:P14 R14:S14 T14:U14 V14:W14 B15:M15 N15:O15 P15:Q15 R15:S15 T15:U15 B16:D16 E16:Q16 R16:S16 T16:U16 B17:U17".split(' '),
    labels:{
      B1:"制程质量信息反馈表\nManufacturing process Quality Information Feedback Sheet",
      B2:"问题来源\nProblem sources",
      F2:"客户\nclient",
      J2:"紧急程度\nUrgency",
      N2:"产品名称\nproduct",
      R2:"生产单号\nPO Production",
      B3:"订单数量\n(PCS)PO quantity",
      F3:"抽检数\n(PCS)Sampling number",
      J3:"不良数\n(PCS)Defect quantity",
      N3:"不良率\nReject ratio",
      R3:"责任人\nResponsible person",
      B4:"责任单位\nResponsible unit",
      F4:"时间\ntime",
      J4:"发生地点\nWhere",
      N4:"标准\nstandard",
      B5:"问题描述Problem description",
      P5:"不良描述及图示：Poor description and illustration:  ",
      B7:"检验判定\nInspectiondecision",
      F7:"检验员\nInspector",
      J7:"日期\nDate",
      N7:"处理方式\nprocess mode",
      P7:"□ 返修Repair  □挑选Sorting   □ 特采AOD   □ 其他Other___________________________________",
      B9:"紧急围堵Emergency containment",
      B10:"发生原因：Occurrence reason",
      L10:"流出原因：Reasons for outflow",
      B12:"再发防止对策：Preventive Actions",
      L12:"流出防止对策：Outflow prevention strategy",
      B14:"执行日期\nExec Date：",
      E14:"担当\nTake on：",
      H14:"审核Verifier：",
      L14:"执行日期\nExec Date：",
      O14:"担当\nTake on：",
      R14:"审核Verifier：",
      B15:"标准化standardization：□技术规格书/图纸Technical specifications/drawings  □工艺卡/SOP  □检验标准/规范Inspection standards/specifications  □其它other",
      N15:"标准编号\nstandardnumber",
      R15:"担当/日期\nTake on/Date：",
      B16:"QC效果确认QC verification of effectiveness",
      E16:"□ 对策有效，可以关闭Countermeasure works. You can shut it down         \n□ 对策无效，需要再次回答，问题说明____________________________________________\n  Countermeasure is invalid, need to answer again, question description________________________________________",
      R16:"检验员/日期\nInspector/date",
      B17:"备注/Remarks：\n1、责任单位接到此单后，必须在“回馈”栏内填写相应的处理对策及纠正预防措施，两个工作日内回复3D，五个工作日内回复完整改善报告。\nAfter receiving this order, the responsible unit must fill in the corresponding countermeasures and corrective and preventive measures in the \"Feedback\" column, and reply with 3D within two working days and a complete improvement report within five working days.\n2、QC于再次进料检验时必须对供应商之回馈对策进行评估、查核，并记录于相应栏内。\nDuring the re-incoming inspection, the supplier's feedback countermeasures must be evaluated, checked, and recorded in the corresponding column."
    }
  };

  function reportCells(record, measures) {
    const cells={...reportLayout.labels};
    const fields={
      D2:'问题来源',H2:'客户',L2:'紧急程度',P2:'产品',T2:'Batch information 发生批次号',
      D3:'订单数量',H3:'抽检数量',L3:'不良数量',P3:'不良率(%)',T3:'责任担当',
      D4:'责任部门',H4:'When 发生时间',L4:'Where 发生地点',P4:'Why 标准是什么/实际是什么',
      B6:'What 发生问题',P6:'附件',D7:'提报人',D9:'紧急围堵',B11:'发生原因',L11:'流出原因'
    };
    for (const [address,field] of Object.entries(fields)) cells[address]=recordValue(record,field);
    if (cells.L2==='特急') cells.L2='extra urgent';
    if (cells.L2==='加急') cells.L2='urgent';
    function measureValues(field, relatedField) {
      return measures.filter(m=>!relatedField || recordValue(m,relatedField))
        .map(m=>recordValue(m,field)).filter(Boolean).join('\n');
    }
    cells.B13=measureValues('再发防止对策');
    cells.L13=measureValues('流出防止对策');
    cells.D14=measureValues('实际完成时间','再发防止对策');
    cells.N14=measureValues('实际完成时间','流出防止对策');
    cells.G14=measureValues('责任人','再发防止对策');
    cells.Q14=measureValues('责任人','流出防止对策');
    return cells;
  }
  function reportRows(cells) {
    const rows=Array.from({length:17},()=>Array(23).fill(''));
    for (const [address,value] of Object.entries(cells)) {
      rows[Number(address.slice(1))-1][address.charCodeAt(0)-65]=value;
    }
    return rows;
  }
  function reportPreview(cells) {
    const spans={};
    for (const range of reportLayout.merges) {
      const [from,to]=range.split(':');
      spans[from]=to.charCodeAt(0)-from.charCodeAt(0)+1;
    }
    const markup=reportRows(cells).map((row,i)=>{
      const cols=[];
      for (let col=1;col<=20;) {
        const address=String.fromCharCode(65+col)+(i+1), span=spans[address] || 1;
        cols.push(`<td colspan="${span}" style="white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;max-width:none;line-height:1.45;padding:6px">${escape(row[col])}</td>`);
        col+=span;
      }
      return '<tr>'+cols.join('')+'</tr>';
    }).join('');
    return '<div class="table-scroll"><table class="data-table" style="min-width:900px;width:100%;table-layout:fixed"><tbody>'+markup+'</tbody></table></div>';
  }
  function exportFeedbackReport(table,index) {
    const row=table.rows[index], record=recordMap(table,row);
    const id=recordValue(record,'问题编码');
    const name='制程质量信息反馈表'+(id?'-'+id:'')+'.xlsx';
    const original=Array.isArray(row) && table.page.originalReports?.[id];
    if (original) {
      const bytes=Uint8Array.from(atob(original),c=>c.charCodeAt(0));
      return downloadBlob(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),name);
    }
    const cells=reportCells(record,recordMeasures(table,row,record));
    const fromSnapshot=state.data?.mode==='snapshot';
    downloadBlob(xlsx(reportRows(cells),reportLayout),fromSnapshot ? name.replace(/\.xlsx$/, '-快照生成.xlsx') : name);
  }

  function exportWorkbook(table, entries) {
    let data;
    const {exportFields, exportRows} = table.page;
    if (isFeedback(table.page) && Array.isArray(exportFields) && Array.isArray(exportRows) && table.codeField) {
      const idIndex=exportFields.indexOf('问题编码');
      const byId=new Map(exportRows.map(r=>[r[idIndex],r]));
      const originals=new Map(table.page.rows.map(r=>[cell(r,table.codeField),r]));
      const columns=exportFields.map(label=>table.fields.find(col=>col.label===(label==='LOOP'?'问题来源':label)));
      const records=entries.map(({row})=>{
        const id=cell(row,table.codeField), original=originals.get(id), exported=byId.get(id);
        // A published export can differ from the list even for the same issue. Keep
        // its exact values unless the local user revised that particular list field.
        return columns.map((col,i)=>{
          if (!col) return exported?.[i] ?? '';
          const value=cell(row,col);
          return exported && original && value===cell(original,col) ? exported[i] ?? '' : value;
        });
      });
      data=[exportFields,...records];
    } else {
      data=[table.fields.map(col=>col.label),...entries.map(({row})=>table.fields.map(col=>cell(row,col)))];
    }
    downloadBlob(xlsx(data),(isFeedback(table.page)?'质量反馈':table.page.title || '菲律宾质量反馈圈')+'.xlsx');
  }

  function navMarkup() {
    const entries = pageEntries();
    const groups = [];
    for (const [id, page] of entries) {
      const group = page.group || '';
      if (!groups.length || groups[groups.length-1][0]!==group) groups.push([group,[]]);
      groups[groups.length-1][1].push([id, page]);
    }
    return [...groups].map(([group, list]) => {
      const closed = group && state.groupState[group] !== true;
      const header = group ? `<button type="button" class="nav-group" data-action="group" data-value="${escape(group)}" aria-expanded="${!closed}"><span aria-hidden="true">▦</span><span>${escape(group)}</span><i aria-hidden="true">${closed ? '›' : '⌄'}</i></button>` : '';
      const links = list.map(([id, page]) => `<button type="button" title="${escape(page.title)}" data-action="nav" data-value="${escape(id)}" class="nav-item${id === state.page ? ' active' : ''}" ${id === state.page ? 'aria-current="page"' : ''}><span class="nav-icon" aria-hidden="true">${escape(page.icon || '▤')}</span><span>${escape(page.title || id)}</span></button>`).join('');
      return `<div class="menu-group">${header}<div${closed ? ' hidden' : ''}>${links}</div></div>`;
    }).join('');
  }

  function filtersMarkup(config, fields) {
    const filters = (config.filters || []).map(item => typeof item === 'string' ? {key:item, label:item} : item);
    if (!filters.length) return '';
    return `<form data-filter-form class="filters">${filters.map(item => {
      const key = item.key || item.label;
      const val = state.query[key] || '';
      const label = item.label || fields.find(field => field.key === key)?.label || key;
      const id = 'filter-' + encodeURIComponent(key);
      let control;
      if (item.options) {
        control = `<select id="${escape(id)}" name="${escape(key)}"><option value="">${escape(item.placeholder || '请选择')}</option>${item.options.map(option => {
          const text = getText(option);
          const value = String(typeof option === 'string' ? option : option.value ?? text);
          return `<option value="${escape(value)}"${val === value ? ' selected' : ''}>${escape(text)}</option>`;
        }).join('')}</select>`;
      } else {
        control = `<input id="${escape(id)}" type="${item.type === 'date' ? 'date' : 'text'}" name="${escape(key)}" value="${escape(val)}" placeholder="${escape(item.placeholder || '请输入')}" autocomplete="off">`;
      }
      return `<label class="field" for="${escape(id)}"><span>${escape(label)}</span>${control}</label>`;
    }).join('')}<div class="filter-actions"><button type="submit" class="btn primary">搜索</button>${button('reset-filters','重置')}</div></form>`;
  }

  function sourceMarkup() {
    const mode = state.data?.mode === 'snapshot' ? '原始业务快照' : '脱敏演示数据';
    return `<p class="source-summary">当前数据来源：<strong>${mode}</strong>${state.data?.capturedAt ? `<br>采集时间：${escape(state.data.capturedAt)}` : ''}</p><div class="source-controls"><label class="btn primary source-file">选择原始数据文件<input data-import-file type="file" accept=".zip,.html,.htm,.json" hidden></label>${demoData ? button('use-demo','使用脱敏演示数据') : ''}${initialData?.mode === 'snapshot' && state.data?.mode !== 'snapshot' ? button('use-embedded','打开内置业务快照') : ''}</div><p class="modal-help">可选择配套 ZIP、单文件 HTML 或 snapshot.json，文件仅在当前浏览器读取。</p>`;
  }

  function detailMarkup(table, index) {
    const row = table.rows[index];
    if (!row) return '<p class="empty">未找到这条记录</p>';
    const extra = !Array.isArray(row) && Array.isArray(row.details) ? row.details : [];
    const items = [...table.fields.map(col => [col.label,cell(row,col)]), ...extra.map(item => [item.label,getText(item.value)])];
    return `<dl class="detail-grid">${items.map(([label,value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value) || '—'}</dd></div>`).join('')}</dl>`;
  }

  function formFields(table, modal) {
    let spec = table.config.forms?.[modal.title] || table.config.formFields || [];
    if (!spec.length && isApprovers(table.page)) {
      spec=approverFields.map(label=>{
        const col=table.fields.find(f=>sameField(f.label,label));
        const options=table.config.options?.[label] || (label==='班次' && col ? [...new Set(table.rows.map(r=>cell(r,col)).filter(Boolean))]:null);
        return {key:col?.key || label,label,required:true,options:options?.length?options:null};
      });
    }
    if (!spec.length && /用户管理|角色管理|菜单管理/.test(table.page.title || '')) {
      spec=table.fields.filter(col=>!['创建时间','操作','序号'].some(key=>sameField(key,col.label))).map(col=>({key:col.key,label:col.label}));
    }
    return spec.map(item => typeof item === 'string' ? {key:item,label:item} : item);
  }

  function formContent(table, modal) {
    const items = formFields(table, modal);
    const row = table.rows[modal.index];
    const existing = (key) => {
      const col = table.fields.find(field => field.key===key || sameField(field.label,key));
      return row ? (col ? cell(row,col) : getText(row[key])) : '';
    };
    return `<form id="ph-local-form" data-local-form class="edit-grid">${items.map(item => {
      const key = item.key || item.label, value = existing(key), label = item.label || key;
      const attributes = `name="${escape(key)}"${item.required?' required':''}${item.readonly?' readonly':''}`;
      let control;
      if (Array.isArray(item.options)) {
        control = `<select ${attributes}><option value="">请选择</option>${item.options.map(opt => {
          const label=getText(opt), val=String(typeof opt==='string'?opt:opt.value??label);
          return `<option value="${escape(val)}"${val===value?' selected':''}>${escape(label)}</option>`;
        }).join('')}</select>`;
      } else if (item.type==='textarea') control = `<textarea ${attributes} rows="3">${escape(value)}</textarea>`;
      else control=`<input ${attributes} type="${['date','number','time','text'].includes(item.type)?item.type:'text'}" value="${escape(value)}">`;
      return `<label class="field"><span>${item.required?'<b class="required">*</b> ':''}${escape(label)}</span>${control}</label>`;
    }).join('')}</form>`;
  }

  function applyRecord(table, index, values, save=true) {
    const patch = localEdits[table.sourceKey] ||= {changed:{},added:[]};
    const old = table.rows[index];
    const row = old && Array.isArray(old) ? Object.fromEntries(table.fields.map(col => [col.key,cell(old,col)])) : {...old};
    Object.assign(row,values);
    const code=old && table.codeField && cell(old,table.codeField);
    if (code && isFeedback(table.page)) {
      const shared=localEdits.sharedFeedback ||= {changes:{},removed:[]};
      shared.changes[code]={...shared.changes[code],...values};
    }
    if (index == null) patch.added.push(row);
    else if (index < table.baseCount) patch.changed[index] = row;
    else patch.added[index-table.baseCount] = row;
    if(save) persistEdits();
  }

  function mailDefaults(manual) {
    const spec=currentPage().mailSettings?.[manual?'manual':'automatic'] || {};
    return localEdits[manual?'manualMail':'automaticMail'] || {
      '邮件主题':spec['邮件主题'] || spec.subject || '',
      '抄送人员':spec['抄送人员'] || spec.cc || '',
      '内容':spec['内容'] || spec.content || (manual?'':'请在三个工作日内回复，问题关闭前会持续提醒。')
    };
  }
  function mailMarkup(modal) {
    const defaults=mailDefaults(modal.manual);
    return `<form id="ph-mail-form" data-mail-form class="edit-grid">${['邮件主题','抄送人员','内容'].map(label=>`<label class="field"><span>${label}</span>${label==='内容'?`<textarea rows="6" name="${label}">${escape(getText(defaults[label]))}</textarea>`:`<input type="text" name="${label}" value="${escape(getText(defaults[label]))}">`}</label>`).join('')}</form>`;
  }

  function swaps(table) {
    const col=table.fields.find(field=>sameField(field.label,'班次'));
    if (!col) return [];
    const all=table.rows.map((row,i)=>[i,cell(row,col)]).filter(([i,v])=>v&&!table.removed.has(i));
    const vals=[...new Set(all.map(([,v])=>v))];
    if(vals.length!==2) return [];
    return all.map(([i,value])=>({i,key:col.key,old:value,value:vals.find(v=>v!==value)}));
  }

  async function inspectImport(file) {
    try {
      const matrix=await readSheet(file);
      if (!matrix.length) throw new Error('文件中没有可读取的数据。');
      const header=matrix.shift();
      const table=currentTable();
      const mapping=(table.page.templateFields || importHeader).map(label=>{
        const index=header.findIndex(name=>name && sameField(name,label));
        if(index<0) throw new Error('缺少模板字段：'+label);
        return {label,index};
      });
      const values=[];
      matrix.forEach((r,index)=>{
        if (!r.some(v=>v?.trim())) return;
        const imported=Object.fromEntries(mapping.map(m=>[m.label,r[m.index]?.trim() || '']));
        const vals=[imported['产品名称'],...['一','二','三'].map(n=>imported[n+'级审批人姓名'] || imported[n+'级审批人工号']),imported['班次']];
        const missing=vals.findIndex(value=>!value);
        if (missing>=0) throw new Error(`本机导入需要填写第 ${index+2} 行的${approverFields[missing]}。`);
        const obj={_template:imported};
        approverFields.forEach((field,i)=>{obj[table.fields.find(col=>sameField(col.label,field))?.key || field]=vals[i];});
        values.push(obj);
      });
      if (!values.length) throw new Error('请先在模板中填写审批人配置。');
      openModal({kind:'import-approvers',title:'导入审批人配置',values});
    } catch(error){notify(error.message||'读取 Excel 失败');}
  }

  async function readSheet(file) {
    if (!file || !/\.xlsx$/i.test(file.name)) throw new Error('请选择 .xlsx 格式的导入模板。');
    if(file.size>20*1024*1024) throw new Error('请选择小于 20 MB 的配置文件。');
    const buf=new Uint8Array(await file.arrayBuffer()), v=new DataView(buf.buffer);
    let end=buf.length-22;
    while(end>=Math.max(0,buf.length-65557) && v.getUint32(end,true)!==0x06054b50) end--;
    if(end<Math.max(0,buf.length-65557)) throw new Error('工作簿格式无效。');
    const count=v.getUint16(end+10,true), xml={};
    let pos=v.getUint32(end+16,true);
    for(let i=0;i<count;i++){
      if(pos+46>buf.length || v.getUint32(pos,true)!==0x02014b50) throw new Error('无法读取工作簿目录。');
      const len=v.getUint16(pos+28,true),name=new TextDecoder().decode(buf.subarray(pos+46,pos+46+len));
      if(name==='xl/sharedStrings.xml'||name==='xl/worksheets/sheet1.xml'){
        const offset=v.getUint32(pos+42,true),size=v.getUint32(pos+20,true),raw=v.getUint32(pos+24,true);
        if(raw>16*1024*1024 || offset+30>buf.length || v.getUint32(offset,true)!==0x04034b50) throw new Error('工作表过大或数据损坏。');
        const start=offset+30+v.getUint16(offset+26,true)+v.getUint16(offset+28,true);
        if(start+size>buf.length) throw new Error('工作表数据不完整。');
        const method=v.getUint16(pos+10,true), chunk=new Blob([buf.subarray(start,start+size)]);
        if(method!==0 && method!==8) throw new Error('不支持当前工作簿的压缩格式。');
        const stream=method===0?chunk.stream():chunk.stream().pipeThrough(new DecompressionStream('deflate-raw'));
        const reader=stream.getReader(),dataBytes=new Uint8Array(raw);
        let used=0;
        try {
          for (;;) {const part=await reader.read();if(part.done)break;
            if(used+part.value.byteLength>raw)throw new Error('工作表大小校验失败。');
            dataBytes.set(part.value,used);used+=part.value.byteLength;
          }
        } catch(error) {await reader.cancel().catch(()=>{});throw error;}
        if(used!==raw)throw new Error('工作表数据不完整。');
        const data=new TextDecoder().decode(dataBytes);
        xml[name]=new DOMParser().parseFromString(data,'application/xml');
      }
      pos+=46+len+v.getUint16(pos+30,true)+v.getUint16(pos+32,true);
    }
    const sheet=xml['xl/worksheets/sheet1.xml'];
    if(!sheet || sheet.querySelector('parsererror')) throw new Error('找不到模板的第一个工作表。');
    const shared=[...(xml['xl/sharedStrings.xml']?.getElementsByTagName('si')||[])].map(el=>[...el.getElementsByTagName('t')].map(t=>t.textContent).join(''));
    return [...sheet.getElementsByTagName('row')].map(el=>{
      const row=[];
      for (const c of el.getElementsByTagName('c')){
        const addr=c.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
        if(!addr) continue;
        const index=[...addr].reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1;
        const value=c.getElementsByTagName('v')[0]?.textContent || '';
        row[index]=c.getAttribute('t')==='s'?shared[Number(value)]||'':c.getAttribute('t')==='inlineStr'?[...c.getElementsByTagName('t')].map(t=>t.textContent).join(''):value;
      }
      return row;
    });
  }

  function removeSelection() {
    const table=currentTable(), indices=[...state.selection];
    const patch=localEdits[table.sourceKey] ||= {changed:{},added:[]};
    patch.removed=[...new Set([...(patch.removed||[]),...indices])];
    if (table.codeField && isFeedback(table.page)) {
      const shared=localEdits.sharedFeedback ||= {changes:{},removed:[]};
      shared.removed=[...new Set([...shared.removed,...indices.map(i=>cell(table.rows[i],table.codeField)).filter(Boolean)])];
    }
    state.selection.clear();
    persistEdits();
    closeModal();
    notify('已从本机副本删除所选记录');
  }

  function shownFields(table) {
    const hidden = state.hiddenColumns[state.page + '/' + state.tab] || [];
    return table.fields.filter(field => !hidden.includes(field.key));
  }

  function tableMarkup(table, entries) {
    const cols = shownFields(table);
    const {lastPage,list:part,total:count,groups}=pageItems(table,entries);
    const checked = groups.length && groups.every(group => state.selection.has(group[0]));
    const selectors = table.config.selectable !== false;
    const operations = table.config.rowActions || [];
    const heads = cols.map(col => `<th scope="col"${col.width ? ` style="min-width:${Math.min(800,Math.max(55,Number(col.width)||80))}px"` : ''}>${escape(col.label)}</th>`).join('');
    const rows = part.map(({row,index,leader}) => {
      const actionCell = operations.length ? `<td class="row-actions">${index===leader?operations.map(label => button('row-action', label, {className:'row-link',value:JSON.stringify([label,leader])})).join(''):''}</td>` : '';
      const selector = selectors ? `<td>${index===leader?`<input type="checkbox" aria-label="选择第 ${index+1} 行" data-action="select-row" data-value="${leader}" ${state.selection.has(leader)?'checked':''}>`:''}</td>` : '';
      return `<tr class="${state.selection.has(leader) ? 'selected' : ''}" data-row="${leader}">${selector}${cols.map(col => `<td title="${escape(cell(row,col))}"><span class="cell-text">${escape(cell(row,col))}</span></td>`).join('')}${actionCell}</tr>`;
    }).join('');
    const unsampled=/未采集|未收录|只记录|仅记录|未导出|未抓取/.test(String(table.config.coverage || '')) || (['users','roles','menus'].includes(state.page) && table.baseCount===0);
    const blank = `<tr><td colspan="${cols.length + Number(selectors) + Number(!!operations.length)}" class="empty">${escape(unsampled ? table.config.coverage || '已核对页面字段，当前快照未收录此目录的业务明细。' : '暂无数据')}</td></tr>`;
    return `<div class="table-scroll" tabindex="0" role="region" aria-label="${escape(table.page.title || '数据表')}"><table class="data-table"><thead><tr>${selectors ? `<th scope="col" class="select-col"><input type="checkbox" aria-label="选择本页" data-action="select-page" ${checked?'checked':''}></th>` : ''}${heads}${operations.length ? '<th scope="col" class="row-actions">操作</th>' : ''}</tr></thead><tbody>${rows||blank}</tbody></table></div><div class="pagination"><span>${unsampled ? (table.config.total != null ? "正式目录共 "+escape(table.config.total)+" 条" : "目录明细未收录") : "共 "+count+" 条"}</span><select data-page-size aria-label="每页条数">${[10,50,100,500].map(n => `<option value="${n}" ${state.pageSize===n?'selected':''}>${n} 条/页</option>`).join('')}</select>${button('prev','‹',{disabled:state.pageNo===1,title:'上一页'})}<span aria-current="page">${state.pageNo}</span>${button('next','›',{disabled:state.pageNo>=lastPage,title:'下一页'})}<label>前往 <input type="number" data-page-go aria-label="页码" value="${state.pageNo}" min="1" max="${lastPage}"> 页</label></div>`;
  }

  function openModal(modal) {
    const trigger = document.activeElement?.closest('[data-action]');
    focusReturn = trigger ? {action:trigger.dataset.action,value:trigger.dataset.value} : null;
    state.modal = modal;
    render();
    root.querySelector('.modal [autofocus], .modal .modal-close')?.focus({preventScroll:true});
  }

  function closeModal() {
    if (state.modal?.parent) {state.modal=state.modal.parent; render(); return;}
    state.modal = null;
    render();
    if (focusReturn) [...root.querySelectorAll('[data-action]')].find(item => item.dataset.action === focusReturn.action && item.dataset.value === focusReturn.value)?.focus({preventScroll:true});
    focusReturn = null;
  }

  function modalMarkup(table) {
    const modal = state.modal;
    if (!modal) return '';
    let title = modal.title || '', content = '';
    if (modal.kind === 'source') { title = '数据来源'; content = sourceMarkup(); }
    if (modal.kind === 'detail') { title = modal.title || '详情'; content = detailMarkup(table, modal.index); }
    if (modal.kind === 'form') content = formContent(table, modal);
    const feedback = modal.kind==='feedback-detail' || modal.kind==='feedback-form';
    if (feedback) content=feedbackContent(table,modal);
    if (modal.kind==='measure') content=`<form id="ph-measure-form" data-measure-form class="form-grid">${measureFields.map(f => feedbackFormField(f,recordValue(modal.parent.measures[modal.index] || {},f),null,false)).join('')}</form>`;
    if (modal.kind==='sheet') {
      const data=modal.parent.draft || recordMap(table,table.rows[modal.parent.index]);
      const measures=modal.parent.measures || recordMeasures(table,table.rows[modal.parent.index],data);
      content=reportPreview(reportCells(data,measures));
    }
    if (modal.kind==='notice') content='<p class="empty">当前离线数据未包含通知消息</p>';
    if (modal.kind==='delete') content=`<p>确认从当前浏览器的本机副本删除选中的 ${state.selection.size} 条记录？</p>${button('delete-confirm','确认删除',{className:'btn danger'})}`;
    if (modal.kind==='mail') content=mailMarkup(modal);
    if (modal.kind==='swap') content=`<p>将在本机副本中对调班次，共 ${modal.items.length} 条配置。</p><p>${escape(modal.items[0]?.old)} ⇄ ${escape(modal.items[0]?.value)}</p>${button('swap-confirm','确定调换',{className:'btn primary'})}`;
    if (modal.kind==='import-approvers') content=modal.values ? `<p>已读取 ${modal.values.length} 条审批人配置。</p>${button('import-confirm','确认导入到本机',{className:'btn primary'})}` : '<label class="field"><span>选择模板文件</span><input type="file" data-approver-import accept=".xlsx"></label>';
    if (modal.kind === 'columns') {
      title = '列设置';
      const shown = new Set(shownFields(table).map(field => field.key));
      content = `<div class="column-choices">${table.fields.map(field => `<label><input type="checkbox" data-column="${escape(field.key)}" ${shown.has(field.key)?'checked':''}> ${escape(field.label)}</label>`).join('')}</div>`;
    }
    const formId=modal.kind==='form'?'ph-local-form':modal.kind==='feedback-form'?'ph-feedback-form':modal.kind==='measure'?'ph-measure-form':modal.kind==='mail'?'ph-mail-form':'';
    const submitLabel=modal.kind==='mail'?(modal.manual?'发送':'确定'):modal.kind==='form'&&isApprovers(table.page)?'确定':'保存';
    return `<div class="modal-backdrop" data-dismiss><section class="modal${feedback?' modal-wide':''}" role="dialog" aria-modal="true" aria-labelledby="ph-dialog-title"><header class="modal-header"><h2 id="ph-dialog-title">${escape(title)}</h2>${button('close-modal','×',{className:'modal-close',title:'关闭'})}</header><div class="modal-body">${content}</div><footer class="modal-footer">${button('close-modal',formId?'取消':'关闭')}${formId?`<button type="submit" form="${formId}" class="btn primary" title="仅在本机模拟">${submitLabel}</button>`:''}</footer></section></div>`;
  }

  function pageMarkup(table) {
    const {config,page,fields} = table;
    if (page.kind==='home' || state.page==='home') {
      const template=document.getElementById('ph-home-template');
      if (template && template.tagName==='TEMPLATE') return template.innerHTML;
    }
    const tabs = page.tabs?.length ? `<div class="tabs" role="tablist">${page.tabs.map(tab => `<button type="button" role="tab" aria-selected="${state.tab===tab.id}" class="tab${state.tab===tab.id?' active':''}" data-action="tab" data-value="${escape(tab.id)}">${escape(tab.label || tab.title || tab.id)}</button>`).join('')}</div>` : '';
    const actions = (config.actions || []).map(label => button('tool',label,{value:label,className:'btn' + (/^(新增|添加|新建)$/.test(label)?' primary':'')})).join('');
    return `<section class="panel">${tabs}${filtersMarkup(config,fields)}${actions ? `<div class="toolbar">${actions}</div>` : ''}${tableMarkup(table,filteredRows(table))}</section>`;
  }

  function render() {
    const table = currentTable();
    const name = state.data?.brand || 'FLBQDS';
    const mode = state.data?.mode === 'snapshot' ? '原始业务快照' : '脱敏演示数据';
    const scroll = root.querySelector('.table-scroll');
    const offsets = scroll ? [scroll.scrollLeft,scroll.scrollTop] : null;
    root.innerHTML = `<div class="app-shell${state.collapsed?' sidebar-collapsed':''}${state.mobileOpen?' menu-open':''}"><aside class="sidebar"><div class="brand">${escape(name)}</div><nav aria-label="主菜单">${navMarkup()}</nav></aside><button class="nav-scrim" data-action="hide-nav" aria-label="收起菜单"></button><main class="workspace"><header class="topbar">${button('toggle-nav','☰',{className:'drawer-toggle',title:'展开或收起菜单'})}<div class="breadcrumb">${escape(table.page.title || name)}</div>${button('source',mode,{className:'source-btn',title:'选择数据来源'})}<div class="topbar-actions"><span class="topbar-language">语言</span>${button('fullscreen','⛶',{className:'topbar-icon',title:'全屏'})}${button('home','⌂',{className:'topbar-icon',title:'主页'})}${button('notifications','♧',{className:'topbar-icon',title:'通知'})}</div></header><div class="workspace-body">${pageMarkup(table)}</div></main></div>${modalMarkup(table)}<div class="toast" role="status" data-notice ${state.notice ? '' : 'hidden'}>${escape(state.notice)}</div>`;
    if (offsets) root.querySelector('.table-scroll')?.scrollTo(offsets[0],offsets[1]);
  }

  async function switchData(data) {
    state.data = data;
    state.hiddenColumns = {};
    state.modal = null;
    state.notice = '';
    const [page,tab] = readLocation();
    root.innerHTML='<div class="empty" role="status">正在读取本机记录…</div>';
    if (!await loadEdits()) return;
    route(page,tab,false);
  }

  async function importFile(file) {
    if (!file) return;
    try {
      const data = await window.PH_QDS_IO.readFile(file);
      await switchData(data);
      try { await toStorage(sourcePreference + '.imported',data); local.set(sourcePreference,'imported'); notify('已载入原始业务快照'); }
      catch { notify('快照已打开。当前浏览器未能保存，关闭后需重新选择文件。'); }
    } catch (error) { notify(error.message || '读取快照失败'); }
  }

  function runTool(label) {
    const table = currentTable();
    if (label.startsWith('列设置')) return openModal({kind:'columns'});
    if (label.startsWith('全屏')) {
      const task = document.fullscreenElement ? document.exitFullscreen?.() : root.requestFullscreen?.();
      if (task) task.catch(() => notify('此窗口未允许全屏，请使用浏览器全屏。'));
      else notify('可使用浏览器全屏查看此页。');
      return;
    }
    if (label.startsWith('导出')) return exportWorkbook(table,filteredRows(table));
    if (/^(详情|查看)$/.test(label)) {
      if (state.selection.size !== 1) return notify('请先选择一条记录');
      return openModal({kind:'detail',index:[...state.selection][0]});
    }
    runBusinessAction(label);
  }

  function runBusinessAction(label, index) {
    if (index == null && state.selection.size === 1) index = [...state.selection][0];
    const table = currentTable();
    if (label.startsWith('手动邮件') || label.startsWith('自动邮件')) {
      const manual=label.startsWith('手动');
      if (manual && !state.selection.size) return notify('请选择数据');
      return openModal({kind:'mail',manual,title:manual?'手动邮件设置 (发送邮件通知责任担当)':'邮件设置 (发送邮件通知对策责任人)'});
    }
    if (isApprovers(table.page)) {
      if (label.includes('下载')&&label.includes('模板')) return downloadBlob(xlsx([table.page.templateFields || importHeader]),'菲律宾质量反馈审批人导入模板.xlsx');
      if (label.startsWith('导入')) return openModal({kind:'import-approvers',title:'导入审批人配置'});
      if (label.includes('班次')&&label.includes('调换')){
        const items=swaps(table);
        if (!items.length) return notify('当前数据需要两种已维护的班次才能进行本机调换');
        return openModal({kind:'swap',title:'班次一键调换',items});
      }
    }
    if (/^(禁用|启用)/.test(label) && index!=null) {
      const status=table.fields.find(col=>sameField(col.label,'状态'));
      const old=status?cell(table.rows[index],status):'';
      const next=label.includes('/')?(/禁用|停用|未启用/.test(old)?'启用':'禁用'):label.startsWith('禁用')?'禁用':'启用';
      if(status) {applyRecord(table,index,{[status.key]:next});render();notify('本机状态已更新');}
      return;
    }
    if (/^(禁用|启用)/.test(label)) return notify('请先选择一条记录');
    if (label.startsWith('删除')) {
      if (index!=null) state.selection=new Set([index]);
      if (!state.selection.size) return notify('请先勾选记录');
      return openModal({kind:'delete',title:'删除'});
    }
    if (isFeedback(table.page)) {
      if (/^(审核|审批|评估|驳回|提交|关闭)/.test(label) && index==null) return notify('请选择数据');
      if (/^(新增|添加|新建)/.test(label)) return openModal({kind:'feedback-form',title:'质量反馈新增',isNew:true,measures:[],index:null});
      if (/^(编辑|详情|查看)/.test(label) && index!=null) {
        const editing=label.startsWith('编辑');
        return openModal({kind:editing?'feedback-form':'feedback-detail',title:editing?'质量反馈编辑':'质量反馈详情',index});
      }
      if (label.startsWith('导出报告') && index!=null) {
        return exportFeedbackReport(table,index);
      }
    }
    if (index != null && /详情|查看/.test(label)) return openModal({kind:'detail',index,title:label});
    if (formFields(table,{title:label}).length && (/新增|添加|新建/.test(label) || index != null)) {
      return openModal({kind:'form',title:label,index:/新增|添加|新建/.test(label)?null:index});
    }
    notify('当前快照未收录此操作的正式页面');
  }

  root.addEventListener('click', event => {
    const el = event.target.closest('[data-action]');
    if (!el) {
      if (state.modal && event.target.matches('[data-dismiss]')) closeModal();
      return;
    }
    const action = el.dataset.action, value = el.dataset.value;
    switch (action) {
      case 'nav': {
        route(value);
        [...root.querySelectorAll('[data-action="nav"]')].find(item=>item.dataset.value===value)?.focus({preventScroll:true});
        return;
      }
      case 'tab': return route(state.page,value);
      case 'group': state.groupState[value] = state.groupState[value] !== true; return render();
      case 'source': return openModal({kind:'source'});
      case 'fullscreen': return runTool('全屏');
      case 'home': return route(pageEntries().find(([key,page])=>key==='home'||page.kind==='home')?.[0]);
      case 'notifications': return openModal({kind:'notice',title:'通知'});
      case 'delete-confirm': return removeSelection();
      case 'swap-confirm': {
        if(state.modal?.kind!=='swap') return;
        const table=currentTable();
        for(const item of state.modal.items) applyRecord(table,item.i,{[item.key]:item.value},false);
        persistEdits(); closeModal(); return notify('本机班次已调换');
      }
      case 'import-confirm': {
        if(state.modal?.kind!=='import-approvers'||!state.modal.values) return;
        const table=currentTable();
        for(const values of state.modal.values) applyRecord(table,null,values,false);
        persistEdits();closeModal();return notify('审批人配置已导入本机');
      }
      case 'measure-add':
      case 'measure-edit': {
        if (state.modal?.kind!=='feedback-form') return;
        if (state.modal.isNew) return notify('请先保存问题，再进行对策新增操作');
        readFeedbackDraft();
        const parent=state.modal;
        return openModal({kind:'measure',title:action==='measure-add'?'添加对策':'编辑对策',index:action==='measure-add'?null:Number(value),parent});
      }
      case 'sheet-view': {
        if (state.modal?.kind==='feedback-form') readFeedbackDraft();
        return openModal({kind:'sheet',title:'制程质量信息反馈表',parent:state.modal});
      }
      case 'use-demo': if (demoData) { local.set(sourcePreference,'demo'); switchData(demoData); } return;
      case 'use-embedded': if (initialData?.mode === 'snapshot') { local.set(sourcePreference,'embedded'); switchData(initialData); } return;
      case 'toggle-nav':
        if (window.matchMedia('(max-width: 767px)').matches) state.mobileOpen = !state.mobileOpen;
        else state.collapsed = !state.collapsed;
        return render();
      case 'hide-nav': state.mobileOpen=false; return render();
      case 'close-modal': return closeModal();
      case 'reset-filters': state.query={}; state.pageNo=1; state.selection.clear(); return render();
      case 'tool': return runTool(value);
      case 'row-action': { const [label,index] = JSON.parse(value); return runBusinessAction(label,index); }
      case 'prev': state.pageNo--; return render();
      case 'next': state.pageNo++; return render();
      case 'select-row':
        if (el.checked) state.selection.add(Number(value)); else state.selection.delete(Number(value));
        return render();
      case 'select-page': {
        const table=currentTable();
        const {groups}=pageItems(table,filteredRows(table));
        for (const [leader] of groups) if (el.checked) state.selection.add(leader); else state.selection.delete(leader);
        return render();
      }
    }
  });
  root.addEventListener('submit', event => {
    if (event.target.matches('[data-mail-form]')) {
      event.preventDefault();
      if(state.modal?.kind!=='mail') return;
      const manual=state.modal.manual;
      localEdits[manual?'manualMail':'automaticMail']=Object.fromEntries(new FormData(event.target));
      persistEdits();closeModal();
      notify(manual?'本机已记录模拟发送':'本机邮件设置已保存');
      return;
    }
    if (event.target.matches('[data-feedback-form]')) {
      event.preventDefault();
      const modal=state.modal;
      if (modal?.kind!=='feedback-form') return;
      readFeedbackDraft();
      if (modal.isNew) {
        const missing=[...requiredFeedbackFields].find(key=>!String(modal.draft[key] ?? '').trim());
        if (missing) return notify('请填写'+missing);
      }
      let table=currentTable();
      const values=matureRecord(table,modal);
      if (!Object.keys(modal.draft).some(key=>!['提报人','附件'].includes(key) && String(modal.draft[key]).trim())) return notify('请填写问题信息');
      if (modal.isNew && table.page.tabs?.length) {
        const all=table.page.tabs.find(tab=>tab.id==='all'||tab.label==='全部');
        if(all && state.tab!==all.id) { route(state.page,all.id); table=currentTable(); }
      }
      const index=modal.isNew?table.rows.length:modal.index;
      applyRecord(table,modal.index,values);
      if (modal.isNew) {state.modal={kind:'feedback-form',title:'质量反馈编辑',index}; render();}
      else closeModal();
      notify('问题已保存到本机');
      return;
    }
    if (event.target.matches('[data-measure-form]')) {
      event.preventDefault();
      const modal=state.modal;
      if (modal?.kind!=='measure') return;
      const measure={...modal.parent.measures[modal.index]};
      for (const [key,value] of new FormData(event.target)) {
        if(typeof value==='string') measure[key]=value;
        else if(value.name) measure[key]=[measure[key],value.name].filter(Boolean).join('、');
      }
      if (!Object.values(measure).some(value=>String(value).trim())) return notify('请填写对策信息');
      if(modal.index==null) modal.parent.measures.push(measure); else modal.parent.measures[modal.index]=measure;
      state.modal=modal.parent;
      render();
      notify('对策已添加，请保存问题');
      return;
    }
    if (event.target.matches('[data-local-form]')) {
      event.preventDefault();
      const modal = state.modal;
      if (modal?.kind==='form') {
        applyRecord(currentTable(),modal.index,Object.fromEntries(new FormData(event.target)));
        closeModal();
        notify('已保存到本机');
      }
      return;
    }
    if (!event.target.matches('[data-filter-form]')) return;
    event.preventDefault();
    state.query=Object.fromEntries(new FormData(event.target));
    state.selection.clear();
    state.pageNo=1;
    render();
  });
  root.addEventListener('change', event => {
    const el=event.target;
    if (el.matches('[data-approver-import]')) {if(el.files[0]) inspectImport(el.files[0]); return;}
    if (el.matches('[data-import-file]')) { importFile(el.files[0]); return; }
    if (el.matches('[data-page-size]')) { state.pageSize=Number(el.value)||20; state.pageNo=1; render(); return; }
    if (el.matches('[data-page-go]')) { state.pageNo=Math.floor(Number(el.value))||1; render(); return; }
    if (el.matches('[data-column]')) {
      const key = state.page + '/' + state.tab;
      const hidden = new Set(state.hiddenColumns[key] || []);
      if (el.checked) hidden.delete(el.dataset.column); else hidden.add(el.dataset.column);
      if (hidden.size >= currentTable().fields.length) { el.checked=true; notify('请至少保留一个显示列'); return; }
      state.hiddenColumns[key]=[...hidden]; render();
    }
  });
  root.addEventListener('dblclick', event => {
    if (event.target.closest('button,input,select')) return;
    const tr=event.target.closest('tr[data-row]');
    if (tr) runBusinessAction('详情',Number(tr.dataset.row));
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (state.modal) closeModal();
      else if (state.mobileOpen) { state.mobileOpen=false; render(); }
    }
    if (event.key === 'Tab' && state.modal) {
      const focusable = [...root.querySelectorAll('.modal button:not(:disabled), .modal input:not([type="hidden"]), .modal select, .modal textarea, .modal a[href]')].filter(el=>el.getClientRects().length);
      const first = focusable[0], last=focusable[focusable.length-1];
      if (first && event.shiftKey && document.activeElement === first) {event.preventDefault(); last.focus();}
      else if (last && !event.shiftKey && document.activeElement===last) {event.preventDefault(); first.focus();}
    }
  });
  window.addEventListener('hashchange', () => {
    const [page,tab='']=readLocation();
    if (page !== state.page || tab !== state.tab) route(page,tab,false);
  });
  async function initialize() {
    if (!initialData || !pageEntries().length) {
      root.innerHTML = '<p class="empty">当前页面缺少菲律宾质量反馈圈数据。</p>';
      return;
    }
    root.innerHTML='<div class="empty" role="status">正在读取本机记录…</div>';
    const saved = local.get(sourcePreference);
    if (saved === 'imported') {
      try { const data=await fromStorage(sourcePreference + '.imported'); if(data?.mode==='snapshot') state.data=data; }
      catch { /* The bundled version remains available offline. */ }
    } else if (saved==='demo' && demoData) state.data=demoData;
    const [page,tab]=readLocation();
    if (await loadEdits()) route(page,tab,false);
  }
  initialize();
})();

// 校验技能 JSON 字段：把技能对象通过标准输入传入，校验失败返回非零退出码。
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  raw += chunk;
});
process.stdin.on('end', () => {
  const errors = [];
  let skill;
  try {
    skill = JSON.parse(raw);
  } catch {
    console.log(JSON.stringify({ valid: false, errors: ['标准输入不是合法 JSON'] }, null, 2));
    process.exit(1);
  }
  if (!skill || typeof skill !== 'object' || Array.isArray(skill)) errors.push('技能必须是 JSON 对象');
  const id = String(skill?.id || '');
  if (!/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(id)) errors.push('id 仅允许小写字母、数字和连字符');
  for (const field of ['name', 'description', 'instructions']) {
    if (!String(skill?.[field] || '').trim()) errors.push(`${field} 不能为空`);
  }
  const agentIds = Array.isArray(skill?.agentIds) ? skill.agentIds : [];
  const allowed = new Set(['canvas-primary', 'editor-primary', 'text-primary', 'director-primary']);
  if (!agentIds.length) errors.push('agentIds 至少包含一个 Agent');
  for (const agentId of agentIds) {
    if (!allowed.has(String(agentId))) errors.push(`未知 Agent：${agentId}`);
  }
  const scripts = Array.isArray(skill?.scripts) ? skill.scripts : [];
  for (const item of scripts) {
    if (!/^(?:scripts|script)\//.test(String(item?.path || ''))) errors.push(`脚本路径不在 scripts/ 下：${item?.path}`);
    if (!String(item?.content || '').trim()) errors.push(`脚本内容为空：${item?.path}`);
  }
  console.log(JSON.stringify({ valid: errors.length === 0, errors }, null, 2));
  process.exit(errors.length === 0 ? 0 : 1);
});

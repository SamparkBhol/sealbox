function nextReview() {
  var res = sealboxCall_('get', '/reviews/next');
  if (!res.task) return null;
  var show = function (v) { return typeof v === 'string' ? v : JSON.stringify(v, null, 2); };
  return {
    change: res.change.id,
    title: res.change.title,
    task: res.task.id,
    question: res.task.question,
    context: show(res.task.context),
    left: show(res.task.left),
    right: show(res.task.right)
  };
}

function recordReview(change, task, choice, note) {
  if (['left', 'right', 'tie'].indexOf(choice) < 0) throw new Error('Choose left, right or tie.');
  var body = { choice: choice };
  if (note) body.note = String(note).slice(0, 1000);
  var res = sealboxCall_('post', '/changes/' + encodeURIComponent(change) + '/tasks/' + encodeURIComponent(task), body);
  return { status: res.change.status, next: nextReview() };
}

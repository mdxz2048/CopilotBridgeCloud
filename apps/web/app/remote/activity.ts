export type Activity = {running: boolean; unread: boolean; updatedAt?: number};
const activityKey = 'bridge.remote.thread-activity';

export function loadActivity(): Map<string, Activity> {
  try {return new Map(Object.entries(JSON.parse(localStorage.getItem(activityKey) ?? '{}')));}
  catch {return new Map();}
}

export function recordActivity(activity: Map<string, Activity>, id: string, current: Omit<Activity, 'unread'>, viewed = false) {
  const previous = activity.get(id);
  if (previous?.updatedAt !== undefined && current.updatedAt !== undefined && current.updatedAt < previous.updatedAt)
    return previous;
  const updated = current.updatedAt !== undefined && previous?.updatedAt !== undefined && current.updatedAt > previous.updatedAt;
  const unread = viewed && !current.running ? false : Boolean(previous?.unread ||
    (!current.running && previous && (previous.running || updated)));
  activity.delete(id);
  const next = {...current, unread, updatedAt: current.updatedAt ?? previous?.updatedAt};
  activity.set(id, next);
  return next;
}

export function saveActivity(activity: Map<string, Activity>) {
  while (activity.size > 400) activity.delete(activity.keys().next().value!);
  try {localStorage.setItem(activityKey, JSON.stringify(Object.fromEntries(activity)));} catch {}
}

type Tap = {actionIdentifier:string; notification:{request:{identifier:string;content:{
  data?:unknown;title?:string|null;body?:string|null
}}}};
type Emitter = {
  DEFAULT_ACTION_IDENTIFIER:string;
  addNotificationResponseReceivedListener:(cb:(r:Tap)=>void)=>{remove:()=>void};
  getLastNotificationResponse:()=>Tap|null;
  clearLastNotificationResponse:()=>void;
};

const string = (v:unknown) => typeof v === 'string' ? v : '';

export function readTap(r:Tap, action:string) {
  if (r.actionIdentifier !== action) return null;
  const {identifier,content} = r.notification.request;
  const d = content.data as Record<string,unknown> | undefined;
  if (!d || !['critical_route_alert','critical_route_alert_summary','route_alert'].includes(string(d.type))) return null;
  const route = string(d.routeId || d.route_id);
  return {
    identifier,
    routeId: /^[a-zA-Z0-9_-]{1,160}$/.test(route) ? route : '',
    alertId: string(d.alertId || d.alert_id || (Array.isArray(d.alertIds) && d.alertIds[0])),
    title: string(content.title) || string(d.topEvent) || string(d.event) || 'Route alert',
    body: string(d.expandedBody) || string(d.longText) || string(content.body) || string(d.collapsedBody),
  };
}

export type Notice = NonNullable<ReturnType<typeof readTap>>;
// Keep notification contents out of deep links and accept only app-generated keys.
export const notices = new Map<string,Notice>();

export function listenForAlerts(api:Emitter, open:(n:Notice)=>void) {
  let last:string | undefined;
  const handle = (r:Tap) => {
    const n = readTap(r,api.DEFAULT_ACTION_IDENTIFIER);
    if (!n || n.identifier === last) return;
    last = n.identifier;
    open(n);
    api.clearLastNotificationResponse();
  };
  const sub = api.addNotificationResponseReceivedListener(handle);
  const initial = api.getLastNotificationResponse();
  if (initial) handle(initial);
  return () => sub.remove();
}

export function prioritize<T extends {id?:string;alert_id?:string}>(alerts:T[], id:string) {
  const i = id ? alerts.findIndex(a=>a.id === id || a.alert_id === id) : -1;
  return i > 0 ? [alerts[i], ...alerts.slice(0,i), ...alerts.slice(i+1)] : alerts;
}

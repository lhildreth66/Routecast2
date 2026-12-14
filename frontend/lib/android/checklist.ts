type Item = {id:number;text:string;checked:boolean};

export function restore(raw:string): Item[] | null {
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.every(x => Number.isSafeInteger(x?.id) &&
      typeof x.text === 'string' && typeof x.checked === 'boolean') &&
      new Set(list.map(x=>x.id)).size === list.length ? list : null;
  } catch { return null; }
}

export const resetChecks = (list:Item[]) => list.map(item=>({...item,checked:false}));
export const progress = (list:Item[]) => list.length ? list.filter(i=>i.checked).length*100/list.length : 0;

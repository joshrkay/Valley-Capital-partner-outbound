// The move forms of one deal: one small form for each stage it can go to. No script: each is a plain form posted to the move action. The form carries the
// stage as drawn (`expectFrom`) and the deal's `updatedAt` as drawn (`seen`), so a page that is out of date is refused, never overwritten. Who moves the deal
// is the signed-in principal on the server. A reason is a fixed list, never free text; a warning that needs a tick has its own box; a move a hard check
// refuses shows the refusal in plain words instead of a button.
import { moveDealAction } from './actions.js';

export default function MoveForms({ id, expectFrom, seen, options, q = '', back = null }) {
  if (!options?.length) return null;
  return (
    <div className="moves">
      {options.map((o) => (
        <form key={o.to} action={moveDealAction} className="small">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="to" value={o.to} />
          <input type="hidden" name="expectFrom" value={expectFrom} />
          <input type="hidden" name="seen" value={seen ?? ''} />
          <input type="hidden" name="q" value={q} />
          {back ? <input type="hidden" name="back" value={back} /> : null}
          {o.refusal ? <p className="muted">Cannot move to {o.label}: {o.refusal}</p> : (
            <>
              {o.reasons.list.length ? (
                <label>Reason
                  <select name="reason" required={o.reasons.required} defaultValue={o.reasons.required ? o.reasons.list[0].code : ''}>
                    {o.reasons.required ? null : <option value="">No reason given</option>}
                    {o.reasons.list.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                  </select>
                </label>
              ) : null}
              {o.warnings.map((w) => (
                <label key={w.flag}><input type="checkbox" name={`flag:${w.flag}`} value="1" /> {w.words} I have seen this.</label>
              ))}
              <button type="submit">Move to {o.label}</button>
            </>
          )}
        </form>
      ))}
    </div>
  );
}

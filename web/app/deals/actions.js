'use server';
import { redirect } from 'next/navigation';
import { requirePrincipal, flash } from '../../lib/session.mjs';
import * as A from '../../lib/deals-actions.mjs';

// Each action checks the signed-in principal, runs the engine's own function in a unit of work (web/lib/deals-ops.mjs), says what happened in one
// plain message and goes back to the deal (web/lib/deals-actions.mjs, tested). Nothing is sent and nobody is contacted.
const deps = { requirePrincipal: () => requirePrincipal(), flash, redirect };

export const createDealAction = async (fd) => A.create(fd, deps);
export const startDealAction = async (fd) => A.start(fd, deps);
export const saveInputsAction = async (fd) => A.saveInputs(fd, deps);
export const saveRunAction = async (fd) => A.saveRun(fd, deps);
export const moveDealAction = async (fd) => A.move(fd, deps);
export const pickParcelAction = async (fd) => A.pickParcel(fd, deps);
export const clearParcelAction = async (fd) => A.clearParcel(fd, deps);
export const recordSubmarketAction = async (fd) => A.recordSubmarket(fd, deps);
export const removeSubmarketAction = async (fd) => A.removeSubmarket(fd, deps);

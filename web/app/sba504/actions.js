'use server';
import { redirect } from 'next/navigation';
import { requirePrincipal, flash } from '../../lib/session.mjs';
import * as A from '../../lib/sba504-actions.mjs';

// Each action checks the signed-in principal, re-reads the search from the form's hidden copy of the URL's query and checks it again with the
// engine's own rules, then goes back to the same search with a one-time message (web/lib/sba504-actions.mjs, tested). Nothing is sent.
const back = (fd, fn) => A.back(fd, fn, { requirePrincipal: () => requirePrincipal(), flash, redirect });

export const refreshAction = async (fd) => back(fd, A.refresh(fd));
export const queueSearchAction = async (fd) => back(fd, A.queueSearch(fd));
export const saveSearchAction = async (fd) => back(fd, A.saveSearch(fd));

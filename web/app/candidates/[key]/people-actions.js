'use server';
import { redirect } from 'next/navigation';
import { requirePrincipal, flash } from '../../../lib/session.mjs';
import { rebuild } from '../../../lib/people-actions.mjs';

// Queues people.build for this bank only; see web/lib/people-actions.mjs (tested). Nothing is sent to anyone.
export const rebuildPeopleAction = async (fd) => rebuild(fd, { requirePrincipal: () => requirePrincipal(), flash, redirect });

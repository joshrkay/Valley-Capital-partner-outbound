'use server';
import { redirect } from 'next/navigation';
import { requirePrincipal, flash } from '../../../../lib/session.mjs';
import { submitQualification } from '../../../../lib/opportunity-qualification.mjs';
export const reviewAction = async (fd) => submitQualification(fd,{requirePrincipal,flash,redirect});

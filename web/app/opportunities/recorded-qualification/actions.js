'use server';
import {redirect} from 'next/navigation';
import {requirePrincipal,flash} from '../../../lib/session.mjs';
import {submitRecordedQualification} from '../../../lib/opportunity-recorded-qualification.mjs';
export const reviewAction=async fd=>submitRecordedQualification(fd,{requirePrincipal,flash,redirect});

import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { AdminAuditEntry, AdminSubject, SuspensionRecord } from '@dossier/contract';
import type { AuditLogStore, SuspensionStore } from '../admin/ports';
import { ADMIN_AUDIT_MODEL, SUSPENSION_MODEL } from './admin.schemas';

@Injectable()
export class MongoSuspensionStore implements SuspensionStore {
  constructor(@InjectModel(SUSPENSION_MODEL) private readonly model: Model<SuspensionRecord>) {}

  async find(subject: AdminSubject): Promise<SuspensionRecord | null> {
    return this.model
      .findOne({ subjectKind: subject.kind, subjectId: subject.id })
      .lean<SuspensionRecord>()
      .exec();
  }

  /**
   * One query for several subjects.
   *
   * A fleet's cloud answer needs its own hold and its account's, and that
   * decision sits on the hot path of every dispatch. Two awaited `find`s per
   * dispatch is the repeated-lookup shape CP §6.14 names.
   */
  async findMany(subjects: readonly AdminSubject[]): Promise<SuspensionRecord[]> {
    if (subjects.length === 0) return [];
    return this.model
      .find({ $or: subjects.map((s) => ({ subjectKind: s.kind, subjectId: s.id })) })
      .lean<SuspensionRecord[]>()
      .exec();
  }

  /**
   * One atomic round trip against the unique index.
   *
   * `findOne` then `create` is the race CP §6.3 names, and two admins acting on
   * one abuse report within the same minute is ordinary rather than exotic.
   */
  async suspend(record: SuspensionRecord): Promise<SuspensionRecord> {
    const row = await this.model
      .findOneAndUpdate(
        { subjectKind: record.subjectKind, subjectId: record.subjectId },
        { $set: record },
        { new: true, upsert: true },
      )
      .lean<SuspensionRecord>()
      .exec();
    return row ?? record;
  }

  async reinstate(subject: AdminSubject): Promise<boolean> {
    const result = await this.model
      .deleteOne({ subjectKind: subject.kind, subjectId: subject.id })
      .exec();
    return result.deletedCount > 0;
  }

  async list(limit: number): Promise<SuspensionRecord[]> {
    return this.model
      .find({})
      .sort({ suspendedAt: -1 })
      .limit(limit)
      .lean<SuspensionRecord[]>()
      .exec();
  }
}

@Injectable()
export class MongoAuditLogStore implements AuditLogStore {
  constructor(@InjectModel(ADMIN_AUDIT_MODEL) private readonly model: Model<AdminAuditEntry>) {}

  /**
   * Upsert on the entry id rather than insert.
   *
   * An audit write is void-fired by the service and is therefore the one write
   * here with no caller waiting to see a duplicate-key error; making it
   * idempotent means a retry adds a line to the log rather than an unhandled
   * rejection to the process.
   */
  async record(entry: AdminAuditEntry): Promise<void> {
    await this.model
      .findOneAndUpdate({ id: entry.id }, { $setOnInsert: entry }, { upsert: true })
      .lean()
      .exec();
  }

  async recent(limit: number): Promise<AdminAuditEntry[]> {
    return this.model
      .find({})
      .sort({ at: -1 })
      .limit(limit)
      .lean<AdminAuditEntry[]>()
      .exec();
  }

  async forSubject(subject: AdminSubject, limit: number): Promise<AdminAuditEntry[]> {
    return this.model
      .find({ subjectKind: subject.kind, subjectId: subject.id })
      .sort({ at: -1 })
      .limit(limit)
      .lean<AdminAuditEntry[]>()
      .exec();
  }
}

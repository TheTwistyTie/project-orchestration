import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS project_journal(
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, logical_id TEXT NOT NULL, request_id TEXT NOT NULL,
 message_id TEXT NOT NULL, payload TEXT NOT NULL, record TEXT NOT NULL,
 UNIQUE(logical_id,request_id))`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_journal_page ON project_journal(logical_id,sequence DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_journal_chain ON project_journal(logical_id,message_id,sequence DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS project_journal_route ON project_journal(logical_id,json_extract(record,'$.sender'),sequence DESC) WHERE json_extract(record,'$.kind')='handoff'`;
  yield* sql` INSERT OR IGNORE INTO project_journal(logical_id,request_id,message_id,payload,record)
 SELECT o.logical_id,'route/'||json_extract(j.value,'$.requestId')||'/'||h.key,json_extract(j.value,'$.requestId'),'',
 json_object('version',1,'origin','host','handoff',json(h.value),'id',json_extract(j.value,'$.requestId'),'messageId',json_extract(j.value,'$.requestId'),'kind','handoff','at',json_extract(j.value,'$.at'),
 'sender',json_extract(h.value,'$.threadId'),'recipient',json_extract(h.value,'$.next'),'revision',json_extract(j.value,'$.revision'),
 'permissionRevision',0,'recipientRevision',0,'route',json_extract(j.value,'$.requestId'),'actor',coalesce(json_extract(j.value,'$.actor'),'owner'),
 'device',coalesce(json_extract(j.value,'$.device'),''),'priority',0,'text','')
 FROM project_ownership o,json_each(o.record,'$.topics.journal') j, json_each(j.value,'$.handoffs') h ORDER BY o.logical_id, j.key,h.key`;
  // Retain owner acknowledgements past the capped board history, in the same transaction.
  yield* sql`CREATE TRIGGER IF NOT EXISTS project_journal_handoff AFTER UPDATE OF record ON project_ownership
 WHEN json_extract(NEW.record,'$.topics.journal[#-1].revision')=NEW.revision
 BEGIN
 INSERT INTO project_journal(logical_id,request_id,message_id,payload,record)
 SELECT NEW.logical_id,'route/'||json_extract(j.value,'$.requestId')||'/'||h.key,json_extract(j.value,'$.requestId'),'',
 json_object('version',1,'origin','host','handoff',json(h.value),'id',json_extract(j.value,'$.requestId'),'messageId',json_extract(j.value,'$.requestId'),'kind','handoff','at',json_extract(j.value,'$.at'),
 'sender',json_extract(h.value,'$.threadId'),'recipient',json_extract(h.value,'$.next'),'revision',NEW.revision,
 'permissionRevision',0,'recipientRevision',0,'route',json_extract(j.value,'$.requestId'),'actor',coalesce(json_extract(j.value,'$.actor'),'owner'),
 'device',coalesce(json_extract(j.value,'$.device'),''),'priority',0,'text','')
 FROM json_each(NEW.record,'$.topics.journal') j, json_each(j.value,'$.handoffs') h WHERE json_extract(j.value,'$.revision')=NEW.revision;
 END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS project_journal_activation AFTER UPDATE OF record ON project_ownership
 WHEN json_extract(NEW.record,'$.coordinator.ready')=1 AND coalesce(json_extract(OLD.record,'$.coordinator.ready'),0)=0
 BEGIN
 INSERT INTO project_journal(logical_id,request_id,message_id,payload,record) VALUES(NEW.logical_id,'activation/'||NEW.revision,'activation/'||NEW.revision,'',
 json_object('version',1,'origin','host','id','activation/'||NEW.revision,'messageId','activation/'||NEW.revision,'kind','activation','at',strftime('%Y-%m-%dT%H:%M:%fZ','now'),
 'sender',null,'recipient',json_extract(NEW.record,'$.coordinator.threadId'),'revision',NEW.revision,'permissionRevision',0,'recipientRevision',0,'route',null,'actor','owner','device','','priority',0,'text',''));
 END`;
});

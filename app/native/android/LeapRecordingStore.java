package com.leapmore.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import org.json.JSONArray;
import org.json.JSONObject;

final class LeapRecordingStore extends SQLiteOpenHelper {
    LeapRecordingStore(Context context) {
        super(context, "leapmore-phone.db", null, 2);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL(
            "CREATE TABLE locations(vehicle TEXT NOT NULL, at INTEGER NOT NULL, lat REAL, lon REAL, speed REAL, PRIMARY KEY(vehicle, at)) WITHOUT ROWID");
        createQueue(db);
    }
    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        if (oldVersion < 2)
            createQueue(db);
    }
    private void createQueue(SQLiteDatabase db) {
        db.execSQL(
            "CREATE TABLE pending(seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, entry TEXT NOT NULL, UNIQUE(scope,at,kind))");
        db.execSQL("CREATE INDEX pending_scope ON pending(scope,seq)");
        db.execSQL(
            "CREATE TABLE checkpoint(scope TEXT PRIMARY KEY, report INTEGER NOT NULL, plugged INTEGER NOT NULL, success INTEGER NOT NULL, written INTEGER NOT NULL)");
    }
    void clear(String vehicle) {
        getWritableDatabase().delete("locations", "vehicle=?", new String[] {vehicle});
    }

    private void insert(SQLiteDatabase db, String scope, long at, String kind, JSONObject row) {
        db.execSQL("INSERT OR IGNORE INTO pending(scope,at,kind,entry) VALUES(?,?,?,?)",
            new Object[] {scope, at, kind, row.toString()});
    }
    void stage(String scope, JSONArray frames) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (int i = 0; i < frames.length(); i++) {
                JSONObject f = frames.getJSONObject(i);
                insert(db, scope, f.getLong("at"), f.optString("tripBoundary", "frame"),
                    RecorderCloud.json("frame", f));
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }
    String sample(String scope, RecordingSample s, int delay, long now) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            long last = 0, written = 0;
            boolean plugged = false;
            try (Cursor c = db.rawQuery(
                     "SELECT report,plugged,written FROM checkpoint WHERE scope=?", new String[] {scope})) {
                if (c.moveToFirst()) {
                    last = c.getLong(0);
                    plugged = c.getInt(1) != 0;
                    written = c.getLong(2);
                }
            }
            String outcome = s.at == 0 || now - s.at > 1_800_000L ? "invalidTime" : "repeat";
            boolean connected = !s.moving() && s.plugged();
            if (s.at > last && now - s.at <= 1_800_000L) {
                insert(db, scope, s.at, "report",
                    RecorderCloud.json("payload", s.payload, "t03", s.t03, "received", now, "delay", delay));
                last = s.at;
                plugged = connected;
                written = System.currentTimeMillis();
                outcome = "committed";
            } else if (s.at == last && last > 0 && !plugged && connected && Math.abs(now - last) <= 90_000) {
                JSONObject frame = RecorderCloud.json("at", last + 1, "tripBoundary", "parked", "changed",
                    new JSONArray(), "data", RecorderCloud.json("charge", "plugged"));
                insert(db, scope, last + 1, "parked", RecorderCloud.json("frame", frame));
                plugged = true;
                written = System.currentTimeMillis();
                outcome = "committed";
            }
            db.execSQL(
                "INSERT OR REPLACE INTO checkpoint(scope,report,plugged,success,written) VALUES(?,?,?,?,?)",
                new Object[] {scope, last, plugged ? 1 : 0, now, written});
            db.setTransactionSuccessful();
            return outcome;
        } finally {
            db.endTransaction();
        }
    }
    JSONObject batch(String scope) throws Exception {
        JSONArray rows = new JSONArray();
        long cursor = 0;
        try (
            Cursor c = getReadableDatabase().rawQuery(
                "SELECT seq,entry FROM pending WHERE scope=? ORDER BY seq LIMIT 128", new String[] {scope})) {
            while (c.moveToNext()) {
                rows.put(new JSONObject(c.getString(1)));
                cursor = c.getLong(0);
            }
        }
        return RecorderCloud.json("rows", rows, "cursor", cursor);
    }
    void ack(String scope, long cursor) {
        getWritableDatabase().delete(
            "pending", "scope=? AND seq<=?", new String[] {scope, String.valueOf(cursor)});
    }
    void clearScope(String scope) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            for (String table : new String[] {"pending", "checkpoint"})
                db.delete(table, "scope=?", new String[] {scope});
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }
    JSONObject stats(String scope) throws Exception {
        JSONObject o = new JSONObject();
        try (Cursor c = getReadableDatabase().rawQuery(
                 "SELECT success,written,report FROM checkpoint WHERE scope=?", new String[] {scope})) {
            if (c.moveToFirst())
                o.put("lastSuccess", c.getLong(0))
                    .put("lastWrite", c.getLong(1))
                    .put("lastReport", c.getLong(2));
        }
        try (Cursor c = getReadableDatabase().rawQuery(
                 "SELECT COUNT(*) FROM pending WHERE scope=?", new String[] {scope})) {
            if (c.moveToFirst())
                o.put("pending", c.getLong(0));
        }
        return o;
    }
}

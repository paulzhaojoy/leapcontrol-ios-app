import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  isOfficialLeapmotorURL, officialNotificationURL, parseNotificationPage, parseNotificationTime,
} from '../src/data/cloud/notificationsModel.ts';

test('maps official notification rows using modelCustomPropertyMapper fields', () => {
  const page = parseNotificationPage({
    _status: 200, code: 200, total: 2,
    data: [
      { messageID: 'm-1', msgTitle: '保养提醒', msgContent: '您的爱车即将到保养周期', msgStatus: '0',
        url: 'https://apptec.leapmotor.cn/lpv/maintain.html', sendTime: '1730000000000', notiType: 2, sendType: 1 },
      { id: 12, title: '活动', content: '限时活动', isReaded: true, url: 'javascript:alert(1)', createDate: '2026-12-01 09:30:00' },
    ],
  });
  assert.equal(page.total, 2);
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].id, 'm-1');
  assert.equal(page.items[0].title, '保养提醒');
  assert.equal(page.items[0].content, '您的爱车即将到保养周期');
  assert.equal(page.items[0].isReaded, false);
  assert.equal(page.items[0].sendTime, 1730000000000);
  assert.equal(page.items[0].url, 'https://apptec.leapmotor.cn/lpv/maintain.html');
  assert.equal(page.items[1].isReaded, true);
  assert.equal(officialNotificationURL(page.items[1].url), undefined);
  assert.equal(parseNotificationTime('2026-12-01 09:30:00'), Date.parse('2026-12-01 09:30:00'.replace(' ', 'T')));
  assert.equal(parseNotificationTime('1730000000'), 1730000000000);
});

test('supports wrapped list payloads and rejects unrecognized responses', () => {
  const wrapped = parseNotificationPage({ data: { list: [{ msgTitle: 'A', msgContent: 'B' }], totalCount: 5 } });
  assert.equal(wrapped.total, 5);
  assert.equal(wrapped.items.length, 1);
  assert.throws(() => parseNotificationPage({ data: { unexpected: true } }), /invalid/);
});

test('tolerates alternate notification list field names, nesting and empty totals', () => {
  const noticeList = parseNotificationPage({ code: 0, data: { noticeList: [{ msgTitle: '保养', msgContent: '提醒' }], totalNum: 3 } });
  assert.equal(noticeList.total, 3);
  assert.equal(noticeList.items[0].title, '保养');
  const nested = parseNotificationPage({ code: 0, data: { data: { records: [{ title: '活动', content: '内容' }], total_count: '2' } } });
  assert.equal(nested.total, 2);
  assert.equal(nested.items[0].content, '内容');
  const unknown = parseNotificationPage({ code: 0, data: { total: 1, banners: [{ id: 'x', title: '未知字段列表项' }] } });
  assert.equal(unknown.items.length, 1);
  const empty = parseNotificationPage({ code: 0, data: { total: 0 } });
  assert.equal(empty.items.length, 0);
  assert.equal(empty.total, 0);
});

test('only allows http(s) links and detects official Leapmotor hosts', () => {
  assert.equal(officialNotificationURL('http://example.com/a'), 'http://example.com/a');
  assert.equal(officialNotificationURL('data:text/html,x'), undefined);
  assert.equal(officialNotificationURL(''), undefined);
  assert.equal(isOfficialLeapmotorURL('https://apptec.leapmotor.cn/x'), true);
  assert.equal(isOfficialLeapmotorURL('https://lptestdrive.leapmotor.com/x'), true);
  assert.equal(isOfficialLeapmotorURL('https://leapmotor.cn.evil.com/x'), false);
});

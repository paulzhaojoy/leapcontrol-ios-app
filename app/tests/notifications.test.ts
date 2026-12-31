import { strict as assert } from 'node:assert';
import test from 'node:test';
import {
  formatReadTime, isOfficialLeapmotorURL, normalNotificationReadFields, officialAppURL, officialNotificationURL,
  parseCarNotificationPage, parseNotificationPage, parseNotificationTime, serviceNotificationReadFields,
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

test('parses official service notification list under serviceNotice key', () => {
  const page = parseNotificationPage({
    code: 200,
    data: {
      total: 1,
      serviceNotice: [
        { id: 'svc-1', msgTitle: '服务通知', msgContent: '保养服务已预约', msgStatus: 0,
          url: 'https://apptec.leapmotor.cn/lpv/service.html', sendTime: '1730000000000', notiType: 3, sendType: 2 },
      ],
    },
  });
  assert.equal(page.total, 1);
  assert.equal(page.items[0].id, 'svc-1');
  assert.equal(page.items[0].title, '服务通知');
  assert.equal(page.items[0].content, '保养服务已预约');
  assert.equal(page.items[0].isReaded, false);
  assert.equal(page.items[0].sendTime, 1730000000000);
});

test('parses official service notification pages using msg key including empty tail pages', () => {
  const first = parseNotificationPage({
    result: 0, message: '请求成功',
    data: { pagenum: 1, total: 126, pages: 7, pagesize: 0, msg: [
      { id: 'svc-1', msgTitle: '服务通知一', msgContent: '保养预约', msgStatus: '0' },
      { id: 'svc-2', msgTitle: '服务通知二', msgContent: '充电权益', msgStatus: '1' },
    ] },
  }, 1, 20);
  assert.equal(first.items.length, 2);
  assert.equal(first.items[0].id, 'svc-1');
  assert.equal(first.items[1].isReaded, true);
  const tail = parseNotificationPage({
    result: 0, message: '请求成功',
    data: { pagenum: 2, total: 126, pages: 7, pagesize: 0, msg: [] },
  }, 2, 20);
  assert.equal(tail.items.length, 0);
  assert.equal(tail.total, 126);
  assert.equal(tail.page, 2);
});

test('treats null data on a successful response as an empty page', () => {
  const notice = parseNotificationPage({ code: 0, data: null }, 1, 20);
  assert.equal(notice.items.length, 0);
  assert.equal(notice.total, 0);
  const car = parseCarNotificationPage({ result: 200, data: null }, 1, 20);
  assert.equal(car.items.length, 0);
  assert.equal(car.total, 0);
});

test('parses official car notification page (data array + count, LMVCarNotificationModel fields)', () => {
  const page = parseCarNotificationPage({
    result: 200,
    data: [
      { sendTime: '2026-12-01 10:00:00', title: '车辆提醒', message: '车窗未关', readFlag: false,
        url: 'https://apptec.leapmotor.cn/lpv/car.html' },
      { sendTime: 1730000000, title: '已读车辆消息', message: '充电完成', readFlag: true },
    ],
    count: 5,
  });
  assert.equal(page.total, 5);
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].title, '车辆提醒');
  assert.equal(page.items[0].content, '车窗未关');
  assert.equal(page.items[0].isReaded, false);
  assert.equal(page.items[0].url, 'https://apptec.leapmotor.cn/lpv/car.html');
  assert.equal(page.items[1].isReaded, true);
  assert.equal(page.items[1].sendTime, 1730000000000);
  assert.ok(page.items[0].id.startsWith('car-'));
  const nested = parseCarNotificationPage({ result: 200, data: { list: [{ title: '嵌套', message: '内容', readFlag: 1 }], count: 1 } });
  assert.equal(nested.total, 1);
  assert.equal(nested.items[0].isReaded, true);
  const empty = parseCarNotificationPage({ result: 200, data: [], count: 0 });
  assert.equal(empty.items.length, 0);
  assert.equal(empty.total, 0);
});

test('builds official read request fields and Beijing readTime', () => {
  assert.equal(formatReadTime(Date.UTC(2026, 11, 1, 16, 5, 9)), '2026-12-02 00:05:09');
  assert.deepEqual(normalNotificationReadFields('m-1', 'u-1', '2026-12-02 00:05:09'), {
    messageID: 'm-1', accountID: 'u-1', msg_type: 'notice', message_type: 'notice', readTime: '2026-12-02 00:05:09',
  });
  assert.deepEqual(serviceNotificationReadFields('svc-1', 'u-1', 'serviceNotice', '2026-12-02 00:05:09'), {
    msgid: 'svc-1', accountid: 'u-1', msg_type: 'serviceNotice', message_type: 'serviceNotice', readTime: '2026-12-02 00:05:09',
  });
});

test('only allows http(s) links and detects official Leapmotor hosts', () => {
  assert.equal(officialNotificationURL('http://example.com/a'), 'http://example.com/a');
  assert.equal(officialNotificationURL('data:text/html,x'), undefined);
  assert.equal(officialNotificationURL(''), undefined);
  assert.equal(isOfficialLeapmotorURL('https://apptec.leapmotor.cn/x'), true);
  assert.equal(isOfficialLeapmotorURL('https://lptestdrive.leapmotor.com/x'), true);
  assert.equal(isOfficialLeapmotorURL('https://leapmotor.cn.evil.com/x'), false);
});

test('forces sr=app on official links including hash routes so H5 treats in-app webview as App', () => {
  assert.equal(officialAppURL('https://apptec.leapmotor.cn/lpv/maintain.html'),
    'https://apptec.leapmotor.cn/lpv/maintain.html?sr=app');
  assert.equal(officialAppURL('https://community.leapmotor.cn/community-detail.html?id=1&sr=h5'),
    'https://community.leapmotor.cn/community-detail.html?id=1&sr=app');
  assert.equal(officialAppURL('https://community.leapmotor.cn/#/article?id=1'),
    'https://community.leapmotor.cn/?sr=app#/article?id=1&sr=app');
  assert.equal(officialAppURL('https://example.com/x?sr=h5'), 'https://example.com/x?sr=h5');
});

test('forces sr=app on official links including hash routes so H5 treats in-app webview as App', () => {
  assert.equal(officialAppURL('https://apptec.leapmotor.cn/lpv/maintain.html'),
    'https://apptec.leapmotor.cn/lpv/maintain.html?sr=app');
  assert.equal(officialAppURL('https://community.leapmotor.cn/community-detail.html?id=1&sr=h5'),
    'https://community.leapmotor.cn/community-detail.html?id=1&sr=app');
  assert.equal(officialAppURL('https://community.leapmotor.cn/#/article?id=1'),
    'https://community.leapmotor.cn/?sr=app#/article?id=1&sr=app');
  assert.equal(officialAppURL('https://example.com/x?sr=h5'), 'https://example.com/x?sr=h5');
});

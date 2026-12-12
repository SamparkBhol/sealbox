@IsTest
private class SealboxReviewTest {
    @IsTest
    static void returnsTheNextTask() {
        Test.setMock(HttpCalloutMock.class, new SealboxMock(200, '{"change":{"id":"chg_4","title":"Warmer tone","project":"support-bot"},"task":{"id":"tsk_9","question":"Which reply would you send?","context":{"ticket":"T1"},"left":"warm 1","right":"plain 1"}}'));
        Test.startTest();
        SealboxNextReview.Result r = SealboxNextReview.next()[0];
        Test.stopTest();
        Assert.isTrue(r.found);
        Assert.areEqual('chg_4', r.changeId);
        Assert.areEqual('tsk_9', r.taskId);
        Assert.areEqual('{"ticket":"T1"}', r.context);
        Assert.areEqual('warm 1', r.left);
    }

    @IsTest
    static void reportsWhenNothingIsWaiting() {
        Test.setMock(HttpCalloutMock.class, new SealboxMock(200, '{"change":null,"task":null}'));
        Test.startTest();
        SealboxNextReview.Result r = SealboxNextReview.next()[0];
        Test.stopTest();
        Assert.isFalse(r.found);
    }

    @IsTest
    static void recordsAChoice() {
        SealboxMock mock = new SealboxMock(200, '{"change":{"status":"running"}}');
        Test.setMock(HttpCalloutMock.class, mock);
        SealboxRecordReview.Request req = new SealboxRecordReview.Request();
        req.changeId = 'chg_4';
        req.taskId = 'tsk_9';
        req.choice = 'Left';
        req.note = 'kinder';
        Test.startTest();
        SealboxRecordReview.Result r = SealboxRecordReview.record(new List<SealboxRecordReview.Request>{ req })[0];
        Test.stopTest();
        Assert.areEqual('running', r.status);
        Assert.areEqual('callout:Sealbox/changes/chg_4/tasks/tsk_9', mock.seen[0].getEndpoint());
        Map<String, Object> sent = (Map<String, Object>) JSON.deserializeUntyped(mock.seen[0].getBody());
        Assert.areEqual('left', sent.get('choice'));
        Assert.isNotNull(mock.seen[0].getHeader('Idempotency-Key'));
    }

    @IsTest
    static void refusesUnknownChoices() {
        SealboxRecordReview.Request req = new SealboxRecordReview.Request();
        req.changeId = 'chg_4';
        req.taskId = 'tsk_9';
        req.choice = 'both';
        try {
            SealboxRecordReview.record(new List<SealboxRecordReview.Request>{ req });
            Assert.fail('expected an error');
        } catch (SealboxClient.SealboxException e) {
            Assert.isTrue(e.getMessage().contains('left, right or tie'));
        }
    }
}

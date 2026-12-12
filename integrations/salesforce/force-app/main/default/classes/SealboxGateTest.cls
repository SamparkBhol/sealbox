@IsTest
private class SealboxGateTest {
    private static final String SHIP = '{"change":"chg_1","verdict":"ship","ship":true,"done":true,"url":"https://sealbox.test/w/acme/c/chg_1","arms":[{"arm":"c1","name":"prompt v13","decision":"ship","reasons":["shown that correct improves"]}]}';

    @IsTest
    static void looksUpByJiraKey() {
        SealboxMock mock = new SealboxMock(200, SHIP);
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        SealboxGate.Verdict v = SealboxGate.lookup(' sup-42 ');
        Test.stopTest();
        Assert.areEqual('ship', v.verdict);
        Assert.isTrue(v.ship);
        Assert.areEqual('shown that correct improves', v.arms[0].reasons[0]);
        Assert.areEqual('callout:Sealbox/gate?jira=SUP-42', mock.seen[0].getEndpoint());
        Assert.areEqual('GET', mock.seen[0].getMethod());
    }

    @IsTest
    static void looksUpByChangeId() {
        SealboxMock mock = new SealboxMock(200, SHIP);
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        SealboxGate.lookup('chg_1');
        Test.stopTest();
        Assert.areEqual('callout:Sealbox/gate?change=chg_1', mock.seen[0].getEndpoint());
    }

    @IsTest
    static void explainsApiErrors() {
        Test.setMock(HttpCalloutMock.class, new SealboxMock(404, '{"error":{"code":"change_missing","message":"No change matches."}}'));
        Test.startTest();
        try {
            SealboxGate.lookup('chg_missing');
            Assert.fail('expected an error');
        } catch (AuraHandledException e) {
            Assert.isTrue(e.getMessage().contains('404'), e.getMessage());
        }
        Test.stopTest();
    }

    @IsTest
    static void refusesBlankReferences() {
        try {
            SealboxGate.lookup('  ');
            Assert.fail('expected an error');
        } catch (AuraHandledException e) {
            Assert.isNotNull(e.getMessage());
        }
    }

    @IsTest
    static void readsTheLinkedFieldFromARecord() {
        Case c = new Case(Subject = 'Refund answers', Sealbox_Change__c = 'SUP-42');
        insert c;
        SealboxMock mock = new SealboxMock(200, SHIP);
        Test.setMock(HttpCalloutMock.class, mock);
        Test.startTest();
        SealboxGate.Verdict v = SealboxGate.forRecord(c.Id, 'Sealbox_Change__c');
        Test.stopTest();
        Assert.areEqual('chg_1', v.change);
        Assert.areEqual('callout:Sealbox/gate?jira=SUP-42', mock.seen[0].getEndpoint());
    }

    @IsTest
    static void refusesUnsafeFieldNames() {
        Case c = new Case(Subject = 'x');
        insert c;
        try {
            SealboxGate.forRecord(c.Id, 'Id FROM User --');
            Assert.fail('expected an error');
        } catch (AuraHandledException e) {
            Assert.isNotNull(e.getMessage());
        }
    }
}

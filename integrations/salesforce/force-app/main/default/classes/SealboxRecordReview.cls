public with sharing class SealboxRecordReview {
    private static final Set<String> CHOICES = new Set<String>{ 'left', 'right', 'tie' };

    public class Request {
        @InvocableVariable(label='Change id' required=true) public String changeId;
        @InvocableVariable(label='Task id' required=true) public String taskId;
        @InvocableVariable(label='Choice (left, right or tie)' required=true) public String choice;
        @InvocableVariable(label='Note') public String note;
    }

    public class Result {
        @InvocableVariable(label='Change status') public String status;
    }

    @InvocableMethod(label='Record Sealbox review' description='Records a blind side by side choice' category='Sealbox' callout=true)
    public static List<Result> record(List<Request> requests) {
        List<Result> out = new List<Result>();
        for (Request req : requests) {
            String choice = req.choice == null ? '' : req.choice.trim().toLowerCase();
            if (!CHOICES.contains(choice)) {
                throw new SealboxClient.SealboxException('Choice must be left, right or tie.');
            }
            Map<String, Object> body = new Map<String, Object>{ 'choice' => choice };
            if (String.isNotBlank(req.note)) {
                body.put('note', req.note.left(1000));
            }
            String path = '/changes/' + EncodingUtil.urlEncode(req.changeId, 'UTF-8') + '/tasks/' + EncodingUtil.urlEncode(req.taskId, 'UTF-8');
            Map<String, Object> res = (Map<String, Object>) SealboxClient.send('POST', path, body);
            Result r = new Result();
            r.status = (String) ((Map<String, Object>) res.get('change')).get('status');
            out.add(r);
        }
        return out;
    }
}

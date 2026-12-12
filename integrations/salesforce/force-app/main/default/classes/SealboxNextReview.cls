public with sharing class SealboxNextReview {
    public class Result {
        @InvocableVariable(label='Found a review') public Boolean found;
        @InvocableVariable(label='Change id') public String changeId;
        @InvocableVariable(label='Change title') public String changeTitle;
        @InvocableVariable(label='Task id') public String taskId;
        @InvocableVariable(label='Question') public String question;
        @InvocableVariable(label='Context') public String context;
        @InvocableVariable(label='Left answer') public String left;
        @InvocableVariable(label='Right answer') public String right;
    }

    @InvocableMethod(label='Next Sealbox review' description='The next blind side by side review waiting in the workspace' category='Sealbox' callout=true)
    public static List<Result> next() {
        Map<String, Object> body = (Map<String, Object>) SealboxClient.send('GET', '/reviews/next', null);
        Result r = new Result();
        Map<String, Object> change = (Map<String, Object>) body.get('change');
        Map<String, Object> task = (Map<String, Object>) body.get('task');
        r.found = task != null;
        if (r.found) {
            r.changeId = (String) change.get('id');
            r.changeTitle = (String) change.get('title');
            r.taskId = (String) task.get('id');
            r.question = (String) task.get('question');
            r.context = SealboxClient.text(task.get('context'));
            r.left = SealboxClient.text(task.get('left'));
            r.right = SealboxClient.text(task.get('right'));
        }
        return new List<Result>{ r };
    }
}
